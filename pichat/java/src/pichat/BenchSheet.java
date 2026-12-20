package pichat;

/**
 * The contact sheet of a test run's frames: a grid, four to a row, each frame scaled to one cell
 * width with a strip under it for its label. Pure layout; the shell draws it.
 */
final class BenchSheet {
  static final int COLUMNS = 4;
  static final int CELL_WIDTH = 270;
  static final int LABEL_HEIGHT = 32;
  static final int GAP = 8;
  static final int MAX_FRAMES = 48;

  private BenchSheet() {}

  /**
   * @param kept how many frames the run holds already
   * @return whether one more fits on the sheet
   */
  static boolean keeps(int kept) {
    return kept < MAX_FRAMES;
  }

  /**
   * @return a frame's height once scaled to the cell width, in sheet pixels
   */
  static int cellHeight(int frameWidth, int frameHeight) {
    return Math.round((float) CELL_WIDTH * frameHeight / frameWidth);
  }

  /**
   * @param count how many frames the sheet holds, at least one
   * @return the sheet's width and height in pixels
   */
  static int[] size(int count, int frameWidth, int frameHeight) {
    int columns = Math.min(count, COLUMNS);
    int rows = (count + COLUMNS - 1) / COLUMNS;
    int rowHeight = cellHeight(frameWidth, frameHeight) + LABEL_HEIGHT + GAP;
    return new int[] {GAP + columns * (CELL_WIDTH + GAP), GAP + rows * rowHeight};
  }

  /**
   * @param index the frame's place in the run, from zero
   * @return the left and top of its cell on the sheet
   */
  static int[] cellOrigin(int index, int frameWidth, int frameHeight) {
    int rowHeight = cellHeight(frameWidth, frameHeight) + LABEL_HEIGHT + GAP;
    return new int[] {
      GAP + (index % COLUMNS) * (CELL_WIDTH + GAP), GAP + (index / COLUMNS) * rowHeight
    };
  }
}
