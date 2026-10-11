import type { UpdateStatus } from '../../../shared/types.ts';

/** Wait for a new server after an update, rather than mistaking an unchanged build for a restart. */
export class UpdateReload {
  private updatingInstance: string | null = null;
  private reloading = false;
  private reload: () => void;

  constructor(reload: () => void) { this.reload = reload; }

  observe(status: UpdateStatus) {
    if (this.reloading) return;
    if (this.updatingInstance && status.instanceId !== this.updatingInstance) {
      this.reloading = true;
      this.reload();
    } else if (status.state === 'updating' || status.state === 'restarting') {
      this.updatingInstance = status.instanceId;
    } else if (status.state === 'error' || status.state === 'current' || status.state === 'available') {
      this.updatingInstance = null;
    }
  }
}
