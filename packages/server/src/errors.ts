export class HostedError extends Error {
  override readonly name = 'HostedError'

  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}
