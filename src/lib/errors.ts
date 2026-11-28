/** A business/HTTP error that route handlers turn into a JSON response. */
export class AppError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, details?: unknown) => new AppError(400, "bad_request", msg, details);
export const unauthorized = (msg = "Login required") => new AppError(401, "unauthorized", msg);
export const forbidden = (msg = "You do not have permission to do this") => new AppError(403, "forbidden", msg);
export const notFound = (msg = "Not found") => new AppError(404, "not_found", msg);
export const conflict = (msg: string, details?: unknown) => new AppError(409, "conflict", msg, details);
export const unprocessable = (msg: string, details?: unknown) => new AppError(422, "business_rule", msg, details);
