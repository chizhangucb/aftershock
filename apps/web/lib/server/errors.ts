/** An error a route answers with its own status and a readable reason. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class NotFound extends HttpError {
  constructor(message: string) {
    super(404, 'not_found', message);
  }
}

export class Conflict extends HttpError {
  constructor(message: string) {
    super(409, 'conflict', message);
  }
}

export class Unprocessable extends HttpError {
  constructor(message: string) {
    super(422, 'cannot_apply', message);
  }
}
