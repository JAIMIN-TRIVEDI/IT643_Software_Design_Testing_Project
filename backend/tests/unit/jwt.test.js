const { describe, it, afterEach } = require("node:test");
const assert = require("node:assert");
const {
  generateToken,
  verifyToken,
  generatePasswordResetToken,
  verifyPasswordResetToken,
  revokeToken,
  isTokenRevoked,
  clearRevokedTokens,
  getJwtSecret
} = require("../../src/utils/jwt");

describe("JWT Utility Tests", () => {
  const originalJwtSecret = process.env.JWT_SECRET;
  const originalResetSecret = process.env.PASSWORD_RESET_SECRET;
  const originalNodeEnv = process.env.NODE_ENV;

  afterEach(() => {
    clearRevokedTokens();
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
    if (originalResetSecret === undefined) delete process.env.PASSWORD_RESET_SECRET;
    else process.env.PASSWORD_RESET_SECRET = originalResetSecret;
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  it("should generate a valid JWT token with payload", () => {
    const payload = { id: "user_123", email: "test@example.com", role: "user" };
    const token = generateToken(payload);

    assert.ok(token, "Token should be generated");
    assert.strictEqual(typeof token, "string");

    const decoded = verifyToken(token);
    assert.strictEqual(decoded.id, "user_123");
    assert.strictEqual(decoded.email, "test@example.com");
    assert.strictEqual(decoded.role, "user");
  });

  it("should reject a malformed or forged token", () => {
    assert.throws(
      () => {
        verifyToken("invalid.token.string");
      },
      (err) => {
        return err.name === "JsonWebTokenError";
      }
    );
  });

  it("should reject an expired token", async () => {
    // Generate token with 1ms expiry
    const payload = { id: "user_expired", email: "exp@example.com" };
    const token = generateToken(payload, "1ms");

    // Wait 50ms for token to expire
    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.throws(
      () => {
        verifyToken(token);
      },
      (err) => {
        return err.name === "TokenExpiredError";
      }
    );
  });

  it("should throw in production when JWT_SECRET is missing", () => {
    delete process.env.JWT_SECRET;
    process.env.NODE_ENV = "production";

    assert.throws(
      () => getJwtSecret(),
      /JWT_SECRET environment variable must be configured in production/
    );
  });

  it("should generate and verify password reset tokens and reject access tokens", () => {
    const resetToken = generatePasswordResetToken({
      id: "user_reset",
      email: "reset@example.com",
      tokenVersion: 3
    });
    const decoded = verifyPasswordResetToken(resetToken);
    assert.strictEqual(decoded.id, "user_reset");
    assert.strictEqual(decoded.email, "reset@example.com");
    assert.strictEqual(decoded.tokenVersion, 3);
    assert.strictEqual(decoded.purpose, "password_reset");

    const accessToken = generateToken({ id: "user_reset", email: "reset@example.com" });
    assert.throws(
      () => verifyPasswordResetToken(accessToken),
      (err) => err.statusCode === 400 && /Invalid token purpose/.test(err.message)
    );

    assert.throws(
      () => verifyPasswordResetToken(""),
      (err) => err.statusCode === 400 && /missing or invalid/.test(err.message)
    );
  });

  it("should revoke active tokens and automatically clear expired entries", async () => {
    const token = generateToken({ id: "u1" }, "5m");
    assert.strictEqual(isTokenRevoked(token), false);

    revokeToken(token);
    assert.strictEqual(isTokenRevoked(token), true);

    revokeToken(null);
    assert.strictEqual(isTokenRevoked(""), false);

    const shortLived = generateToken({ id: "u2" }, "1ms");
    revokeToken(shortLived);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.strictEqual(isTokenRevoked(shortLived), false);
  });
});
