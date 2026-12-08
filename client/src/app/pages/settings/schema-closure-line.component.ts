import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { CompanionRulesService } from '../../core/companion-rules.service';

/**
 * The one status line of the declaration tables' load, shown above the type editor's declarations (lens L4.1, N1).
 *
 * The editor judges edge readings and type relations by tables it loads on first need. Until they arrive it says it is loading; when the load
 * failed it said nothing, so an editor that marks no contradiction looked as if it had checked. The failed line takes the loading line's place:
 * one line at a time, never both. Once the tables are there, nothing.
 */
@Component({
  selector: 'app-schema-closure-line',
  standalone: true,
  imports: [TranslocoPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (companions.rulesFailed()) { <div class="sch-msg info" data-testid="closure-failed">{{ 'spaces.schema.closureFailed' | transloco }}</div> }
    @else if (!companions.rules()) { <div class="sch-msg info" data-testid="closure-loading">{{ 'spaces.schema.closureLoading' | transloco }}</div> }
  `,
})
export class SchemaClosureLineComponent {
  protected readonly companions = inject(CompanionRulesService);
}
