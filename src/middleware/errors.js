class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

class ValidationError extends HttpError {
  constructor(errors, message) {
    const first = Object.values(errors)[0];
    super(422, message || (Array.isArray(first) ? first[0] : String(first || 'The given data was invalid.')));
    this.errors = errors;
  }
}

const asyncWrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

function notFound(req, res) {
  res.status(404).json({ message: 'Not Found' });
}

function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);

  if (error instanceof ValidationError) {
    return res.status(422).json({ message: error.message, errors: error.errors });
  }
  if (error instanceof HttpError) {
    return res.status(error.status).json({ message: error.message });
  }
  if (error && error.code === 'ER_DUP_ENTRY') {
    return res.status(422).json({ message: 'That value is already taken.' });
  }
  if (error && error.name === 'MulterError') {
    const message = error.code === 'LIMIT_FILE_SIZE'
      ? 'The logo field may not be greater than 2048 kilobytes.'
      : error.message;
    return res.status(422).json({ message, errors: { logo: [message] } });
  }
  if (error && error.type === 'entity.parse.failed') {
    return res.status(400).json({ message: 'Invalid JSON body.' });
  }

  console.error(error);
  return res.status(500).json({ message: 'Server Error' });
}

module.exports = { HttpError, ValidationError, asyncWrap, notFound, errorHandler };
