import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { CloudWalk } from './graph-cloud-walk';

/**
 * The Outbound and Inbound pills of the Graph tab's bar (bundle-443, Q-1092; design revision 2: C-F3, C-F4): a labelled group beside Depth,
 * drawn by the tab only with a pick and Direction on. The words are the recall form's direction words, so a walk is named alike across Ythril.
 *
 * What it prevents: the last pill on switched off by a click (the state refuses it, `CloudWalk.toggle`), or taken out of the tab order by
 * `disabled`: it is aria-disabled, keeps the focus and says why in its tooltip.
 */
@Component({
  selector: 'app-graph-walk-group',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe],
  styles: [`
    :host { display: contents; }
    /* the Depth group's look (graph-cloud.styles.ts .cloud-depth): one pill, its buttons the segments */
    .cloud-walk { display: inline-flex; height: 24px; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; background: var(--bg-elevated); }
    .cloud-walk button { min-height: 24px; padding: 0 8px; border: 0; background: transparent; color: var(--text-secondary); font: inherit; font-size: 11.5px; cursor: pointer; }
    .cloud-walk button + button { border-left: 1px solid var(--border); }
    .cloud-walk button[aria-pressed='true'] { background: color-mix(in srgb, var(--accent) 22%, transparent); color: var(--text-primary); font-weight: 600; }
    .cloud-walk button[aria-disabled='true'] { cursor: default; }
    .cloud-walk button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  `],
  template: `
    <div class="cloud-walk" role="group" [attr.aria-label]="'graph.cloud.walk' | transloco">
      <button type="button" [attr.aria-pressed]="walk().out()" [attr.aria-disabled]="walk().locked('out') ? 'true' : null"
        [attr.title]="walk().locked('out') ? ('graph.cloud.walkLast' | transloco) : null" (click)="walk().toggle('out')">{{ 'brain.query.direction.outbound' | transloco }}</button>
      <button type="button" [attr.aria-pressed]="walk().in()" [attr.aria-disabled]="walk().locked('in') ? 'true' : null"
        [attr.title]="walk().locked('in') ? ('graph.cloud.walkLast' | transloco) : null" (click)="walk().toggle('in')">{{ 'brain.query.direction.inbound' | transloco }}</button>
    </div>
  `,
})
export class GraphWalkGroupComponent {
  readonly walk = input.required<CloudWalk>();
}
