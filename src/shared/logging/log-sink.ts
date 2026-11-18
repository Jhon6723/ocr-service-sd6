export interface LogSink {
  log(message: unknown, context?: string): void;
  error(message: unknown, context?: string): void;
  warn(message: unknown, context?: string): void;
}
