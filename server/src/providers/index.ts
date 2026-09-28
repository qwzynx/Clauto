import type { ProviderId } from '../../../shared/types.ts';
import type { Provider } from './types.ts';
import { claude } from './claude.ts';

export const providers: Record<ProviderId, Provider> = { claude };
