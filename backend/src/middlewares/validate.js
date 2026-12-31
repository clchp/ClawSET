'use strict';

const AppError = require('../shared/errors/AppError');

function formatZodIssues(issues) {
  const details = [];

  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
      for (const key of issue.keys) {
        details.push({
          field: key,
          message: 'Campo no permitido.',
        });
      }
      continue;
    }

    const field = Array.isArray(issue.path) && issue.path.length > 0 ? issue.path.join('.') : 'body';
    details.push({
      field,
      message: issue.message,
    });
  }

  return details;
}

function validateBody(schema) {
  return (req, res, next) => {
    const rawBody = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    const parsed = schema.safeParse(rawBody);

    if (!parsed.success) {
      const details = formatZodIssues(parsed.error.issues || []);
      return next(AppError.validationError(details));
    }

    req.body = parsed.data;
    return next();
  };
}

module.exports = {
  validateBody,
  formatZodIssues,
};
