// The persistent transcriber on the streaming zipformer (sherpa-onnx): loads
// the recognizer once, then answers one wav path per stdin line with one JSON
// reply per stdout line — the same protocol as tools/parakeet-serve.cpp, so
// pi-serve's parser in src/whisper.mjs reads either:
//
//   in:  /data/…/window.wav
//   out: {"text":"HELLO THERE","words":[{"word":"HELLO","endMs":600},…]}
//
// Usage: zipformer-serve -m <model-dir>, the directory tools/fetch-sherpa.sh
// fills (encoder/decoder/joiner .int8.onnx and tokens.txt). Each wav decodes
// on a fresh stream, so no state leaks from one window into the next.
// `endMs` is the word's last token's emission time — milliseconds from the
// start of the wav. Text stays as the model writes it: upper case, no
// punctuation.
//
// Run it with LD_LIBRARY_PATH=<sherpa>/lib. Termux's clang writes $PREFIX/lib
// first into every runpath, ahead of any -rpath given, and Termux's own
// onnxruntime package there is another version than the one libsherpa-onnx
// was built against — found first, it fails the load on OrtGetApiBase.
// Build: clang++ -O2 -std=c++17 -I <sherpa>/include zipformer-serve.cpp
//        -L <sherpa>/lib -lsherpa-onnx-c-api -lonnxruntime

#include "sherpa-onnx/c-api/c-api.h"

#include <cmath>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

static void json_escape(const std::string & text, std::string & out) {
    for (char c : text) {
        switch (c) {
            case '"':
                out += "\\\"";
                break;
            case '\\':
                out += "\\\\";
                break;
            case '\n':
                out += "\\n";
                break;
            case '\r':
                out += "\\r";
                break;
            case '\t':
                out += "\\t";
                break;
            default:
                out += c;
        }
    }
}

// One decoded word: the token pieces from a word start on, timed at its last
// token's emission.
struct served_word {
    std::string text;
    int64_t end_ms = 0;
};

// The marker a sentencepiece word start carries, as UTF-8 bytes; sherpa-onnx
// usually hands it over already turned into a leading space.
static const char * const WORD_MARK = "\xe2\x96\x81";

// Seconds of silence fed after the audio: the encoder holds back its last
// chunk until more frames arrive, so without a tail the last word is lost.
static const float TAIL_SECONDS = 0.3f;

// Splits a token into whether it starts a word and the text it adds.
static bool word_start(const char * token, std::string & piece) {
    const size_t mark = strlen(WORD_MARK);
    if (token[0] == ' ') {
        piece = token + 1;
        return true;
    }
    if (strncmp(token, WORD_MARK, mark) == 0) {
        piece = token + mark;
        return true;
    }
    piece = token;
    return false;
}

static std::string reply_for(const SherpaOnnxOnlineRecognizer * recognizer, const std::string & path) {
    const SherpaOnnxWave * wave = SherpaOnnxReadWave(path.c_str());
    if (wave == nullptr) {
        return "{\"error\":\"could not read the audio\"}";
    }
    if (wave->num_samples == 0) {
        SherpaOnnxFreeWave(wave);
        return "{\"text\":\"\",\"words\":[]}";
    }

    const SherpaOnnxOnlineStream * stream = SherpaOnnxCreateOnlineStream(recognizer);
    SherpaOnnxOnlineStreamAcceptWaveform(stream, wave->sample_rate, wave->samples, wave->num_samples);
    std::vector<float> tail(static_cast<size_t>(TAIL_SECONDS * wave->sample_rate), 0.0f);
    SherpaOnnxOnlineStreamAcceptWaveform(stream, wave->sample_rate, tail.data(), static_cast<int32_t>(tail.size()));
    SherpaOnnxOnlineStreamInputFinished(stream);
    SherpaOnnxFreeWave(wave);
    while (SherpaOnnxIsOnlineStreamReady(recognizer, stream)) {
        SherpaOnnxDecodeOnlineStream(recognizer, stream);
    }

    const SherpaOnnxOnlineRecognizerResult * result = SherpaOnnxGetOnlineStreamResult(recognizer, stream);
    std::vector<served_word> words;
    for (int32_t i = 0; i < result->count; i++) {
        std::string piece;
        const bool starts = word_start(result->tokens_arr[i], piece);
        if (starts || words.empty()) {
            if (piece.empty()) {
                continue;
            }
            words.push_back({piece, 0});
        } else {
            words.back().text += piece;
        }
        if (result->timestamps != nullptr) {
            words.back().end_ms = std::llround(result->timestamps[i] * 1000.0);
        }
    }
    SherpaOnnxDestroyOnlineRecognizerResult(result);
    SherpaOnnxDestroyOnlineStream(stream);

    std::string text;
    for (const auto & word : words) {
        if (!text.empty()) {
            text += " ";
        }
        text += word.text;
    }
    std::string out = "{\"text\":\"";
    json_escape(text, out);
    out += "\",\"words\":[";
    bool first = true;
    for (const auto & word : words) {
        if (!first) {
            out += ",";
        }
        first = false;
        out += "{\"word\":\"";
        json_escape(word.text, out);
        out += "\",\"endMs\":" + std::to_string(word.end_ms) + "}";
    }
    out += "]}";
    return out;
}

int main(int argc, char ** argv) {
    std::string dir = ".";
    for (int i = 1; i < argc; i++) {
        if (std::string(argv[i]) == "-m" && i + 1 < argc) {
            dir = argv[++i];
        }
    }
    const std::string encoder = dir + "/encoder.int8.onnx";
    const std::string decoder = dir + "/decoder.int8.onnx";
    const std::string joiner = dir + "/joiner.int8.onnx";
    const std::string tokens = dir + "/tokens.txt";

    SherpaOnnxOnlineRecognizerConfig config;
    memset(&config, 0, sizeof(config));
    config.feat_config.sample_rate = 16000;
    config.feat_config.feature_dim = 80;
    config.model_config.transducer.encoder = encoder.c_str();
    config.model_config.transducer.decoder = decoder.c_str();
    config.model_config.transducer.joiner = joiner.c_str();
    config.model_config.tokens = tokens.c_str();
    config.model_config.provider = "cpu";
    // two threads, as parakeet-serve: half the active core-time of four for
    // a little more wall time — sustained dictation heat is what matters.
    config.model_config.num_threads = 2;
    config.decoding_method = "greedy_search";

    const SherpaOnnxOnlineRecognizer * recognizer = SherpaOnnxCreateOnlineRecognizer(&config);
    if (recognizer == nullptr) {
        std::cerr << "error: failed to load the zipformer from '" << dir << "'" << std::endl;
        return 1;
    }

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) {
            continue;
        }
        std::cout << reply_for(recognizer, line) << std::endl;
    }
    SherpaOnnxDestroyOnlineRecognizer(recognizer);
    return 0;
}
