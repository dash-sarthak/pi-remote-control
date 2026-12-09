// The persistent transcriber: loads Parakeet once, then answers one wav
// path per stdin line with one JSON reply per stdout line, so a dictation
// pass never pays the model load again. The reply shape matches pi-serve's
// parser in src/whisper.mjs:
//
//   in:  /data/…/recording.wav
//   out: {"text":"hello there","words":[{"word":"hello","endMs":600},…]}
//
// `endMs` is the word's last token's t1 in centiseconds × 10 — milliseconds
// from the start of the wav.

#include "parakeet.h"
#include "common-whisper.h"

#include <cstdio>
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

// One decoded word: the token pieces from a word_start run, timed at its
// last token's end.
struct served_word {
    std::string text;
    int64_t end_cs = 0;
};

// The marker a sentencepiece word start carries, as UTF-8 bytes.
static const char * const WORD_MARK = "\xe2\x96\x81";

static std::string reply_for(parakeet_context * pctx, const std::string & path) {
    std::vector<float> pcmf32;
    std::vector<std::vector<float>> pcmf32s;
    if (!read_audio_data(path.c_str(), pcmf32, pcmf32s, false)) {
        return "{\"error\":\"could not read the audio\"}";
    }
    if (pcmf32.empty()) {
        return "{\"text\":\"\",\"words\":[]}";
    }

    parakeet_full_params full_params = parakeet_full_default_params(PARAKEET_SAMPLING_GREEDY);
    // two threads: measured on this phone (1 prime + 5 big + 2 little), a
    // 2.2 s pass decodes in 655 ms against 598 ms on four — a tenth slower
    // for half the active core-time, which is what sustained dictation heats.
    full_params.n_threads = 2;
    if (parakeet_full(pctx, full_params, pcmf32.data(), pcmf32.size()) != 0) {
        return "{\"error\":\"transcription failed\"}";
    }

    std::string text;
    std::vector<served_word> words;
    std::string pieces;
    int64_t end_cs = 0;
    const int n_segments = parakeet_full_n_segments(pctx);
    for (int i = 0; i < n_segments; i++) {
        if (i > 0) {
            text += " ";
        }
        text += parakeet_full_get_segment_text(pctx, i);
        const int n_tokens = parakeet_full_n_tokens(pctx, i);
        for (int j = 0; j < n_tokens; j++) {
            parakeet_token_data td = parakeet_full_get_token_data(pctx, i, j);
            const char * piece = parakeet_token_to_str(pctx, td.id);
            if (td.is_word_start && !pieces.empty()) {
                words.push_back({pieces, end_cs});
                pieces.clear();
            }
            const char * mark = strstr(piece, WORD_MARK);
            pieces += (mark != nullptr ? mark + strlen(WORD_MARK) : piece);
            end_cs = td.t1;
        }
    }
    if (!pieces.empty()) {
        words.push_back({pieces, end_cs});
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
        out += "\",\"endMs\":" + std::to_string(word.end_cs * 10) + "}";
    }
    out += "]}";
    return out;
}

int main(int argc, char ** argv) {
    std::string model = "models/ggml-parakeet-tdt-0.6b-v3.bin";
    for (int i = 1; i < argc; i++) {
        if (std::string(argv[i]) == "-m" && i + 1 < argc) {
            model = argv[++i];
        }
    }

    ggml_backend_load_all();

    parakeet_context_params ctx_params = parakeet_context_default_params();
    // cpu-only: on this phone the decode outruns the gpu context setup.
    ctx_params.use_gpu = false;
    parakeet_context * pctx = parakeet_init_from_file_with_params(model.c_str(), ctx_params);
    if (pctx == nullptr) {
        fprintf(stderr, "error: failed to load Parakeet model from '%s'\n", model.c_str());
        return 1;
    }

    std::string line;
    while (std::getline(std::cin, line)) {
        if (line.empty()) {
            continue;
        }
        std::cout << reply_for(pctx, line) << std::endl;
    }
    parakeet_free(pctx);
    return 0;
}
