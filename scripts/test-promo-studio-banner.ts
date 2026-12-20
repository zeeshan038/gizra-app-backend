/**
 * Promo Studio banner helpers — unit tests (no DB).
 * Run: npm run test:promo-studio-banner
 */
import {
  assertRestaurantOwnsStoredMediaPath,
  containsHebrew,
  rejectExternalImageUrl,
  sponsoredLabelForHeadline,
  xmlEscape,
} from '../src/utils/promoStudio/banner/mediaAccess';
import { PromoStudioBannerError } from '../src/utils/promoStudio/errors';

let failures = 0;

function pass(name: string) {
  console.log(`  ✓ ${name}`);
}

function fail(name: string, detail: string) {
  console.log(`  ✗ ${name} — ${detail}`);
  failures += 1;
}

function assertOk(name: string, ok: boolean, detail = '') {
  if (ok) pass(name);
  else fail(name, detail);
}

assertOk('Hebrew detected', containsHebrew('שווארמה טרייה'));
assertOk('sponsored Hebrew', sponsoredLabelForHeadline('שווארמה') === 'ממומן');
assertOk('sponsored English', sponsoredLabelForHeadline('Fresh deal') === 'Sponsored');
assertOk('xml escape', xmlEscape(`a & b < "`) === 'a &amp; b &lt; &quot;');

try {
  rejectExternalImageUrl('https://evil.com/x.jpg');
  fail('reject external url', 'should throw');
} catch (e) {
  assertOk('reject external url', e instanceof PromoStudioBannerError);
}

const restaurantId = 42;
assertRestaurantOwnsStoredMediaPath(
  restaurantId,
  'abc123def456',
  `promo-studio/restaurants/${restaurantId}/campaigns/1/dish/x.jpg`
);
pass('promo-studio path allowed');

assertRestaurantOwnsStoredMediaPath(restaurantId, 'abc123def456', 'vendors/abc123def456/assets/x.jpg');
pass('vendor path allowed');

try {
  assertRestaurantOwnsStoredMediaPath(restaurantId, 'abc123def456', 'other/restaurant/1.jpg');
  fail('foreign path blocked', 'should throw');
} catch (e) {
  assertOk('foreign path blocked', e instanceof PromoStudioBannerError);
}

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log('\nAll promo-studio banner unit tests passed.');