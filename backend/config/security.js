const { resolveJwtSecret } = require('../utils/securityConfig');

const jwtSecret = resolveJwtSecret(process.env);

module.exports = { jwtSecret, resolveJwtSecret };
