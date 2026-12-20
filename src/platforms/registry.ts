import type { Adapter } from '../lib/types';
import { blinkitAdapter } from './blinkit';
import { instamartAdapter } from './instamart';
import { swiggyAdapter } from './swiggy';
import { zeptoAdapter } from './zepto';
import { zomatoAdapter } from './zomato';

export const adapters: Adapter[] = [zomatoAdapter, swiggyAdapter, instamartAdapter, blinkitAdapter, zeptoAdapter];

export function getAdapter(id: string): Adapter | undefined {
  return adapters.find((a) => a.id === id);
}
