// Clicks on the desktop widget that never reach its page.
//
// The widget has stayed answering the pointer (it opened as it was pointed at) while every click on it was lost
// before the page got it, until the widget was turned off and on. Where such a click goes is not known, but some of it
// still arrives: the mouse moves over the widget with its button held down, or the button comes up, with no press
// before it. The page takes either for the click it was (Widget.svelte), and the window, told of it, replaces itself
// when it happens again (desktop/widget.js).

/** A press that came up where it went down waits this long for the browser's click before it is taken for one itself. */
export const CLICK_DUE_MS = 400;

/**
 * The presses the page saw, as a click needs them, and the ones it should have seen and didn't.
 *
 * Only a press made while the pointer was already in the page, with no button down, can have gone missing in it. One
 * that comes in with the pointer can be an old one: a widget pressed just before GNOME took the mouse (the overview,
 * a menu) never hears the button come up. Under Wayland, X then says it is still down when the pointer comes back, and
 * lets it go a moment later.
 */
export class Presses {
  /** A button went down in the page since all of them were last up. */
  private down = false;
  /** This press was already found missing: it is told once. */
  private told = false;
  /** The pointer was seen in the page with no button down since it came in. */
  private free = false;

  /** A button went down anywhere in the page. */
  pressed() {
    this.down = true;
    this.told = false;
  }

  /** The pointer left the page. */
  left() {
    this.free = false;
  }

  /**
   * The mouse moved with `buttons` held, over the widget's face (`face`) or elsewhere. Whether it is the main button,
   * held on the face, with no press seen: a press that went missing.
   */
  moved(buttons: number, face: boolean): boolean {
    if (buttons === 0) {
      this.down = false;
      this.told = false;
      this.free = true;
      return false;
    }
    if (!(buttons & 1) || this.down || this.told || !this.free || !face) return false;
    this.told = true;
    return true;
  }

  /** The last button came up: whether it was the main one, on the face, ending a press that went missing. */
  released(main: boolean, face: boolean): boolean {
    const lost = main && face && this.free && !this.down && !this.told;
    this.down = false;
    this.told = false;
    return lost;
  }
}
