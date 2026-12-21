import {
  MAX_FASTEST_DURATION_SECONDS,
  MIN_FASTEST_DELIVERY_DISTANCE_KM,
  MIN_FASTEST_DURATION_SECONDS,
} from '../src/utils/deliveryman/weeklyHighlights/constants';

let failures = 0;
function ok(name: string, cond: boolean) {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    console.log(`  ✗ ${name}`);
    failures += 1;
  }
}

console.log('\nWeekly highlights constants\n');
ok('min distance 500m in km', MIN_FASTEST_DELIVERY_DISTANCE_KM === 0.5);
ok('min duration', MIN_FASTEST_DURATION_SECONDS >= 60);
ok('max duration sane', MAX_FASTEST_DURATION_SECONDS > MIN_FASTEST_DURATION_SECONDS);

console.log(`\n${failures === 0 ? 'All passed' : `${failures} failed`}\n`);
process.exit(failures === 0 ? 0 : 1);