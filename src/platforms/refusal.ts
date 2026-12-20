import type { PlatformId } from '../lib/types';
import { isBlinkitRefusal } from './blinkit';
import { isInstamartRefusal } from './instamart';
import { isSwiggyRefusal } from './swiggy';
import { isZeptoRefusal } from './zepto';
import { isZomatoRefusal } from './zomato';

export const refusalPredicates: Record<PlatformId, (json: unknown) => boolean> = {
  zomato: isZomatoRefusal,
  swiggy: isSwiggyRefusal,
  instamart: isInstamartRefusal,
  blinkit: isBlinkitRefusal,
  zepto: isZeptoRefusal,
};
