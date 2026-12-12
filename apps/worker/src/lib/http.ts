// Nest'in HttpException'larının karşılığı. Hata cevabı Nest'in varsayılan
// biçimiyle birebir aynı ({ message, error, statusCode }): web sitesi ve
// Android uygulaması hata metnini bu alanlardan okuyor (bkz. Android
// ApiError.kt, UserError.kt), taşıma sırasında istemciler değişmesin.

const STATUS_NAMES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
};

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string | string[],
  ) {
    super(Array.isArray(body) ? body.join('; ') : body);
  }

  toJSON(): Record<string, unknown> {
    return { message: this.body, error: STATUS_NAMES[this.status] ?? 'Error', statusCode: this.status };
  }
}

export const badRequest = (message: string | string[]) => new HttpError(400, message);
export const unauthorized = (message: string) => new HttpError(401, message);
export const forbidden = (message: string) => new HttpError(403, message);
export const notFound = (message: string) => new HttpError(404, message);
export const conflict = (message: string) => new HttpError(409, message);
export const internal = (message: string) => new HttpError(500, message);

// Nest'te bilinmeyen bir istisna kullanıcıya ayrıntı vermeden bu cevaba düşer.
export const INTERNAL_BODY = { statusCode: 500, message: 'Internal server error' };

// Nest throttler'ının 429 cevabı.
export const TOO_MANY_REQUESTS_BODY = { statusCode: 429, message: 'ThrottlerException: Too Many Requests' };
