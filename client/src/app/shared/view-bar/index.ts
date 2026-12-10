/**
 * The shared view bar (bundle-441, design 4): the frame, its search field, pill and checkbox menu. `VIEW_BAR` is what a tab imports to
 * compose it, the switches slot's marker included.
 */
import { ViewBarComponent, ViewBarKindsSlotDirective, ViewBarSwitchesSlotDirective } from './view-bar.component';
import { ViewBarMenuComponent } from './view-bar-menu.component';
import { ViewBarPillComponent } from './view-bar-pill.component';
import { ViewBarSearchComponent } from './view-bar-search.component';
import { ViewBarSwitchComponent } from './view-bar-switch.component';

export { ViewBarComponent, ViewBarKindsSlotDirective, ViewBarSwitchesSlotDirective, VIEW_BAR_MIN_HEIGHT } from './view-bar.component';
export { ViewBarMenuComponent, MENU_LISTED_CAP, type MenuEntry } from './view-bar-menu.component';
export { ViewBarPillComponent, type PillIcon } from './view-bar-pill.component';
export { ViewBarSearchComponent, SEARCH_MAX_CHARS } from './view-bar-search.component';
export { ViewBarSwitchComponent } from './view-bar-switch.component';
export { VIEW_BAR_TOKENS } from './view-bar.styles';

export const VIEW_BAR = [
  ViewBarComponent, ViewBarSwitchesSlotDirective, ViewBarKindsSlotDirective, ViewBarSearchComponent, ViewBarPillComponent, ViewBarMenuComponent, ViewBarSwitchComponent,
] as const;
