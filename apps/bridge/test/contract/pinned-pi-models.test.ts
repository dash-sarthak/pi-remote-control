import { afterEach, describe, it } from 'node:test';
import { createLogger } from '../../src/logging/logger.js';
import { PiRpcClient } from '../../src/pi-rpc/client.js';
import { assertMatches } from '../support/match.js';
import {
  createIsolatedPiHome,
  ISOLATION_FLAGS,
  PINNED_PI_BIN,
  type IsolatedPiHome,
} from '../support/isolated-pi.js';

/**
 * Every model the phone's model sheet offers (`apps/android/assets/model-plan.js`, `CHOICES`).
 * The bridge forwards the sheet's `set_model` to its pinned pi, so a model missing from that
 * pi's catalog fails on the phone with "Model not found" (STATE.md 2026-12-20, pin drift).
 */
const MODEL_SHEET_MODELS = [
  { provider: 'zai-coding-cn', modelId: 'glm-5.4' },
  { provider: 'zai-coding-cn', modelId: 'glm-5.3-flash' },
] as const;

let home: IsolatedPiHome | undefined;
let client: PiRpcClient | undefined;

afterEach(async () => {
  await client?.close();
  await home?.dispose();
  client = undefined;
  home = undefined;
});

describe('Given the pinned pi with a Z.AI Coding CN key', () => {
  for (const { provider, modelId } of MODEL_SHEET_MODELS) {
    it(`when the model sheet picks ${provider}/${modelId}, then pi adopts it`, async () => {
      home = await createIsolatedPiHome();
      client = await PiRpcClient.start({
        command: PINNED_PI_BIN,
        args: ['--mode', 'rpc', ...ISOLATION_FLAGS],
        cwd: home.workspaceDir,
        // A placeholder key: pi lists a provider's models only once it has credentials. --offline keeps it unused.
        env: { ...home.env, ZAI_CODING_CN_API_KEY: 'placeholder-key' },
        logger: createLogger({ component: 'test', level: 'fatal', write: () => undefined }),
      });

      const response = await client.request({ type: 'set_model', provider, modelId });

      assertMatches(response, { success: true, data: { provider, id: modelId } });
    });
  }
});
