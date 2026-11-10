// Replay limits shared by the TV (Watch) and the phone remote (Screens), so
// the phone never offers what the TV would refuse.

// Delay steps offered in the menus.
export const DELAY_OPTIONS = [0, 5, 10, 15, 30, 60, 120];
// The ± buttons on the phone go up to this.
export const MAX_DELAY_SECONDS = 300;
// How many minutes the TV keeps for replay.
export const BUFFER_OPTIONS = [3, 5, 10];
