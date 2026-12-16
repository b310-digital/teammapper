import { computed, Injectable, signal } from '@angular/core';

/** A previous map can still be closing while another is being edited. */
@Injectable({ providedIn: 'root' })
export class SaveStatus {
  private pending = new Map<object, 'SAVING' | 'UNSAVED'>();
  private state = signal<'SAVING' | 'UNSAVED' | 'SAVED'>('SAVED');
  readonly saved = computed(() => this.state() === 'SAVED');
  readonly label = computed(() => 'OFFLINE_MODE.' + this.state());

  set(writer: object, state: 'SAVING' | 'UNSAVED' | 'SAVED'): void {
    if (state === 'SAVED') this.pending.delete(writer);
    else this.pending.set(writer, state);
    this.state.set(
      [...this.pending.values()].includes('UNSAVED')
        ? 'UNSAVED'
        : this.pending.size
          ? 'SAVING'
          : 'SAVED'
    );
  }
}
