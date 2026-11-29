// The error every API call throws. `code` is the machine-readable code from the server (VALIDATION, SOLD_OUT...).
export class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}
