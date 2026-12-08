export interface ScreenArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface NativeInput {
  move(x: number, y: number): void | Promise<void>;
  button(button: number, down: boolean): void | Promise<void>;
  key(code: string, down: boolean): void | Promise<void>;
  wheel(dx: number, dy: number): void | Promise<void>;
  close(): void | Promise<void>;
}
