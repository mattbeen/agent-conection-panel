import * as jwt from 'jsonwebtoken';
import * as crypto from 'crypto';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

export { publicKey, privateKey };

export function signToken(
  payload: { sub: string; tenantId: string; roles?: string[] },
  opts?: { expiresIn?: number },
): string {
  return jwt.sign(payload, privateKey, {
    algorithm: 'RS256',
    expiresIn: opts?.expiresIn ?? 900,
  });
}

export function signExpiredToken(payload: { sub: string; tenantId: string }): string {
  return jwt.sign(payload, privateKey, {
    algorithm: 'RS256',
    expiresIn: -1,
  });
}
