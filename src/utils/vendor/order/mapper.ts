import { orders, order_details, food } from '@prisma/client';
import {
  deriveOrderValueFromOrder,
  deriveRestaurantListTotal,
  gizraPaysRestaurant,
} from './orderSettlement';
import { mapOrderIdentityFields } from '../../order/orderIdentity';

export type OrderCustomerBrief = {
  f_name: string | null;
  l_name: string | null;
  phone: string | null;
  email?: string | null;
};

export function formatCustomerName(customer?: OrderCustomerBrief | null): string {
  if (!customer) return 'Guest';
  return [customer.f_name, customer.l_name].filter(Boolean).join(' ') || 'Customer';
}

function contactFromDeliveryAddress(raw: string | null | undefined): {
  name?: string;
  phone?: string;
} {
  if (!raw?.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as {
      contact_person_name?: string;
      contact_person_number?: string;
    };
    return {
      name: parsed.contact_person_name?.trim() || undefined,
      phone: parsed.contact_person_number?.trim() || undefined,
    };
  } catch {
    return {};
  }
}

export function mapOrderSummary(
  order: orders,
  customer?: OrderCustomerBrief | null,
  foodImageUrl?: string | null
) {
  const order_value = deriveOrderValueFromOrder(order);
  const restaurant_list_total = deriveRestaurantListTotal(order);
  return {
    id: order.id.toString(),
    user_id: order.user_id?.toString() ?? null,
    restaurant_id: order.restaurant_id?.toString() ?? null,
    order_amount: Number(order.order_amount) || 0,
    order_value,
    restaurant_list_total,
    gizra_pays_you: gizraPaysRestaurant(order_value),
    delivery_charge: Number(order.delivery_charge) || 0,
    total_tax_amount: Number(order.total_tax_amount) || 0,
    order_status: order.order_status,
    payment_status: order.payment_status,
    payment_method: order.payment_method,
    order_type: order.order_type,
    scheduled: order.scheduled,
    schedule_at: order.schedule_at?.toISOString?.() ?? null,
    checked: order.checked,
    created_at: order.created_at,
    customer_name: (() => {
      const fromAddress = contactFromDeliveryAddress(order.delivery_address);
      if (fromAddress.name) return fromAddress.name;
      return formatCustomerName(customer);
    })(),
    customer_phone: (() => {
      const fromAddress = contactFromDeliveryAddress(order.delivery_address);
      return fromAddress.phone ?? customer?.phone ?? null;
    })(),
    is_manual_dispatch: Boolean(order.is_manual_dispatch),
    food_image: foodImageUrl ?? null,
    ...mapOrderIdentityFields(order),
  };
}

export function mapOrderLineItem(
  row: order_details,
  foodRow?: Pick<food, 'id' | 'name' | 'image'> | null
) {
  return {
    id: row.id.toString(),
    food_id: row.food_id?.toString() ?? null,
    food_name: foodRow?.name ?? 'Item',
    food_image: foodRow?.image ?? null,
    price: Number(row.price),
    quantity: Number(row.quantity),
    variation: row.variation,
    add_ons: row.add_ons,
    tax_amount: Number(row.tax_amount),
    total_add_on_price: Number(row.total_add_on_price),
  };
}
