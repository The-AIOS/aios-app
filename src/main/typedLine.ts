import { hasControlChar } from '@the-aios/surface-core/busPayload';

/**
 * The line pty:run types for a command, or null when it must not be typed. A long command is spilled
 * to a script first (`spill`): a script is read by the shell, not by the line editor, so a control
 * character inside it is inert. What is TYPED must hold none (core/busPayload CONTROL_CHAR): the line
 * editor acts on one as a key, whatever the quoting.
 */
export function typedLine(cmd: string, spill: (c: string) => string): string | null {
  const line = spill(cmd);
  return hasControlChar(line) ? null : line;
}
