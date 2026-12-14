import { Component, inject, input, signal } from '@angular/core';
import { MatIcon } from '@angular/material/icon';
import { TranslatePipe } from '@ngx-translate/core';
import {
  OFFLINE_MODE,
  OFFLINE_UPDATES,
} from 'src/app/core/services/map-backend/map-backend-config';

/**
 * Marks a screen of the offline build with a pill that reads "Offline mode".
 * The web version renders nothing. With `withDescription` set, the pill also
 * shows `OFFLINE_MODE.DESCRIPTION`: nobody else sees the maps and changes do
 * not sync with peers. Without it, the pill shows the description as its tooltip and in
 * visually hidden text for screen readers.
 */
@Component({
  selector: 'teammapper-offline-badge',
  template: `
    @if (offlineMode) {
      @let description = 'OFFLINE_MODE.DESCRIPTION' | translate;
      <span
        class="offline-badge"
        [class.with-description]="withDescription()"
        [attr.title]="withDescription() ? null : description">
        <mat-icon aria-hidden="true">cloud_off</mat-icon>
        <strong class="label">{{ 'OFFLINE_MODE.LABEL' | translate }}</strong>
        <span [class.visually-hidden]="!withDescription()" class="description">
          {{ description }}
        </span>
      </span>
      @if (updates && (onMap() || withDescription())) {
        @if (onMap()) {
          <button
            type="button"
            class="save"
            [attr.aria-expanded]="expanded() || updates.prompt()"
            (click)="toggle()">
            <span aria-live="polite">{{
              updates.saves.label() | translate
            }}</span>
            <mat-icon aria-hidden="true">{{
              expanded() || updates.prompt() ? 'expand_more' : 'expand_less'
            }}</mat-icon>
          </button>
        }
        @if (withDescription() || expanded() || updates.prompt()) {
          <section class="status" [class.popover]="onMap()">
            <div class="row">
              <strong>TeamMapper {{ updates.version }}</strong>
              <span role="status">{{
                'OFFLINE_MODE.' + updates.readiness() | translate
              }}</span>
            </div>
            @if (updates.prompt()) {
              <span role="status">{{
                (updates.broken()
                  ? 'TOASTS.APP_UPDATE_BROKEN'
                  : 'TOASTS.APP_UPDATE_READY'
                ) | translate
              }}</span>
              <div class="row">
                <button
                  type="button"
                  class="primary"
                  [disabled]="updates.reloading()"
                  (click)="updates.update()">
                  {{
                    (updates.broken()
                      ? 'OFFLINE_MODE.RELOAD'
                      : 'OFFLINE_MODE.UPDATE'
                    ) | translate
                  }}
                </button>
                @if (!updates.broken()) {
                  <button
                    type="button"
                    [disabled]="updates.reloading()"
                    (click)="updates.later(); expanded.set(false)">
                    {{ 'OFFLINE_MODE.LATER' | translate }}
                  </button>
                }
              </div>
            } @else if (updates.enabled) {
              <div class="row">
                <button
                  type="button"
                  [disabled]="updates.checking()"
                  (click)="updates.check()">
                  {{
                    'OFFLINE_MODE.' +
                      (updates.checking() ? 'CHECKING' : 'CHECK') | translate
                  }}
                </button>
                @if (updates.result()) {
                  <span role="status">{{
                    'OFFLINE_MODE.' + updates.result() | translate
                  }}</span>
                }
              </div>
            }
          </section>
        }
      }
    }
  `,
  styles: `
    :host {
      display: inline-flex;
      position: relative;
      align-items: center;
      gap: 0.35rem;
    }

    /* The web version renders nothing, so the host takes no flex gap. */
    :host:empty {
      display: none;
    }

    .offline-badge {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      padding: 0.25rem 0.75rem 0.25rem 0.5rem;
      border: 1px solid var(--color-offline-badge-border);
      border-radius: 999px;
      background-color: var(--color-offline-badge-bg);
      color: var(--color-offline-badge-text);
      font-size: 0.85rem;
      line-height: 1.3;
    }

    .offline-badge mat-icon {
      flex-shrink: 0;
      width: 20px;
      height: 20px;
      font-size: 20px;
    }

    .offline-badge.with-description {
      border-radius: 12px;
      padding: 0.6rem 1rem 0.6rem 0.75rem;
      font-size: 0.95rem;
    }

    .label {
      white-space: nowrap;
    }

    @media (max-width: 400px) {
      :host(.offline) .label {
        position: absolute;
        clip-path: inset(50%);
      }
      :host(.offline) .offline-badge {
        padding: 0.3rem;
      }
    }
    :host(.offline-notice) {
      flex-direction: column;
    }
    .status {
      display: grid;
      gap: 0.6rem;
      font-size: 0.9rem;
      line-height: 1.4;
      color: var(--color-text-primary);
    }
    .popover {
      position: absolute;
      bottom: calc(100% + 0.5rem);
      left: 0;
      box-sizing: border-box;
      width: min(21rem, calc(100vw - 4.5rem));
      background: var(--color-bg-surface);
      border: 1px solid var(--color-border);
      border-radius: 0.75rem;
      padding: 1rem;
      box-shadow: 0 0.25rem 1rem #0002;
    }
    .row,
    button {
      display: flex;
      align-items: center;
      justify-content: center;
      flex-wrap: wrap;
      gap: 0.5rem;
    }
    button {
      cursor: pointer;
      font: inherit;
      border: 1px solid var(--color-offline-badge-border);
      background: var(--color-bg-surface);
      color: var(--color-text-primary);
      padding: 0.35rem 0.7rem;
      border-radius: 1rem;
    }
    button:hover {
      background: var(--color-offline-badge-bg);
    }
    button.primary {
      background: #146451;
      color: white;
    }
    .save {
      font-size: 0.8rem;
      gap: 0.15rem;
      padding: 0.15rem 0.4rem;
    }
    .visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  `,
  imports: [MatIcon, TranslatePipe],
})
export class OfflineBadgeComponent {
  protected readonly offlineMode = inject(OFFLINE_MODE);

  protected readonly updates = inject(OFFLINE_UPDATES, { optional: true });
  protected readonly expanded = signal(false);
  protected toggle(): void {
    if (this.updates?.prompt()) {
      this.updates.later();
      this.expanded.set(false);
    } else {
      this.expanded.update(value => !value);
    }
  }

  readonly onMap = input(false);
  readonly withDescription = input(false);
}
