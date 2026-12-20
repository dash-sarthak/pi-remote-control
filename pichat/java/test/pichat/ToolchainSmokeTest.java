package pichat;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("the java toolchain")
class ToolchainSmokeTest {
  @Test
  @DisplayName("compiles and runs JUnit 5 specs on Termux")
  void junit_executes() {
    assertEquals(4, 2 + 2);
  }
}
