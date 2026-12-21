import { quoteDeliveryFeeForDestination } from '../../delivery/quoteDeliveryFee';

/** Customer can receive delivery from restaurant at pin (shared with checkout quote). */
export async function isRestaurantDeliverableToCustomer(params: {
  restaurantId: number;
  destinationLat: number;
  destinationLng: number;
}): Promise<boolean> {
  const quote = await quoteDeliveryFeeForDestination({
    restaurantId: params.restaurantId,
    destinationLat: params.destinationLat,
    destinationLng: params.destinationLng,
    applyFreeDelivery: true,
    enforceRestrictions: true,
  });
  return quote.ok;
}