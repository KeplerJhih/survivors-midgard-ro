import { preserveWebglBuffer } from '@/core/display/preserve';
import { GAME_MATCHES } from '@/core/messages';

export default defineContentScript({
  matches: GAME_MATCHES,
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    preserveWebglBuffer(HTMLCanvasElement.prototype as never);
  },
});
