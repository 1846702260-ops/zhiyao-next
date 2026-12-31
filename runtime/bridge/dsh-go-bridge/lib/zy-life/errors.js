// Error type shared by the zy-life modules (feed / ideas / goals / scheduler).
export class ZyLifeError extends Error {
  constructor(code, status, message, details) {
    super(message);
    this.name = 'ZyLifeError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

export const fail = (code, status, message, details) => {
  throw new ZyLifeError(code, status, message, details);
};

export const invalid = (message, details) => fail('zy/invalid-request', 400, message, details);
export const notFound = (message = '资源不存在') => fail('zy/not-found', 404, message);
export const conflict = (message, details) => fail('zy/conflict', 409, message, details);
export const unsupported = (message, details) => fail('zy/unsupported', 501, message, details);
export const forbidden = (message, details) => fail('zy/forbidden', 403, message, details);
