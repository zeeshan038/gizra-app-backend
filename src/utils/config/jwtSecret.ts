/** Values published in this repository. Anyone can sign valid tokens with them. */
const PUBLIC_PLACEHOLDERS = new Set([
  'your_jwt_secret_here',
  'change_me',
  'change_me_to_a_long_random_string',
  'dev_or_match_prod_if_testing_auth',
]);

/** Secret for all app JWTs. There is deliberately no default. */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret?.trim()) throw new Error('JWT_SECRET is not set');
  // Returned untrimmed so tokens signed before this helper existed stay valid.
  return secret;
}

/** Call at startup: refuses to boot without a secret, warns if it is a public one. */
export function assertJwtSecretConfigured(): void {
  if (PUBLIC_PLACEHOLDERS.has(getJwtSecret().trim())) {
    console.warn(
      '[security] JWT_SECRET is a public placeholder, so tokens can be forged. ' +
        'Replace it with a long random value (this signs every user out).'
    );
  }
}
