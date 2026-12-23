import { ConsoleLogger, Logger, LogLevel } from '@nestjs/common'
import configService from '../config.service'
import { redactLogValue, redactText } from './redact'

/** Nest's console logger, with sensitive data removed from all it prints. */
export class RedactingLogger extends ConsoleLogger {
  private readonly secrets = configService.getSecrets()

  protected override printMessages(
    messages: unknown[],
    context?: string,
    logLevel?: LogLevel,
    writeStreamType?: 'stdout' | 'stderr',
    errorStack?: unknown
  ): void {
    super.printMessages(
      messages.map((message) => this.redact(message)),
      context,
      logLevel,
      writeStreamType,
      this.redact(errorStack)
    )
  }

  // Nest's error() prints the stack in a step of its own, and calls this
  // without one when it has none.
  protected override printStackTrace(stack?: string): void {
    if (stack) super.printStackTrace(redactText(stack, this.secrets))
  }

  private redact(value: unknown): unknown {
    return redactLogValue(value, this.secrets)
  }
}

/**
 * Routes every `Logger` of this process through a `RedactingLogger`. Each
 * entry point calls it before it logs or creates the Nest application.
 */
export const installRedactingLogger = (logLevels?: LogLevel[]): void => {
  Logger.overrideLogger(new RedactingLogger('', logLevels ? { logLevels } : {}))
}
