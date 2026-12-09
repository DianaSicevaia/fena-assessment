/**
 * Reference data for local development and tests.
 *
 * No seed data was supplied with the brief, so this set follows the given
 * customer/product structures and deliberately covers the edge cases the
 * Orders module must handle (see docs/01-domain-design.md §10).
 * Prices are net (excl. VAT) in minor units.
 */

type Category = 'furniture' | 'electronics' | null;

export interface SeedProduct {
  id: string;
  name: string;
  shortDescription: string;
  inStock: number;
  allowSellingWhenOutOfStock: boolean;
  category: Category;
  priceList: { gbpMinor?: number; eurMinor?: number };
}

export interface SeedCoupon {
  code: string;
  expired: boolean;
  discountPercentage: number;
  category: Category;
}

export interface SeedCustomer {
  id: string;
  name: string;
  email: string;
  deliveryCountry: 'GB' | 'IE';
  orderCurrency: 'GBP' | 'EUR';
  completedOrdersCount: number;
  abandonedOrdersCount: number;
  discountCoupons: SeedCoupon[];
}

export const products: SeedProduct[] = [
  {
    id: 'prod-oak-desk',
    name: 'Oak Writing Desk',
    shortDescription: 'Solid oak desk, 120 × 60 cm, with a cable tray.',
    inStock: 12,
    allowSellingWhenOutOfStock: false,
    category: 'furniture',
    priceList: { gbpMinor: 34900, eurMinor: 39900 },
  },
  {
    id: 'prod-office-chair',
    name: 'Ergonomic Office Chair',
    shortDescription: 'Mesh back, adjustable lumbar support and armrests.',
    inStock: 25,
    allowSellingWhenOutOfStock: false,
    category: 'furniture',
    priceList: { gbpMinor: 18900, eurMinor: 21900 },
  },
  {
    // Edge case: out of stock but backorderable → can be ordered, stock goes negative.
    id: 'prod-walnut-bookshelf',
    name: 'Walnut Bookshelf',
    shortDescription: 'Five-shelf bookcase in walnut veneer. Made to order.',
    inStock: 0,
    allowSellingWhenOutOfStock: true,
    category: 'furniture',
    priceList: { gbpMinor: 24900, eurMinor: 28900 },
  },
  {
    // Edge case: out of stock and NOT backorderable → cannot be ordered.
    id: 'prod-three-seat-sofa',
    name: 'Three-Seat Sofa',
    shortDescription: 'Linen-blend upholstery, feather cushions.',
    inStock: 0,
    allowSellingWhenOutOfStock: false,
    category: 'furniture',
    priceList: { gbpMinor: 89900, eurMinor: 99900 },
  },
  {
    id: 'prod-ultrabook',
    name: '14" Ultrabook Laptop',
    shortDescription: '16 GB RAM, 512 GB SSD, all-day battery.',
    inStock: 8,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 109900, eurMinor: 124900 },
  },
  {
    // Edge case: odd price to exercise rounding.
    id: 'prod-headphones',
    name: 'Noise-Cancelling Headphones',
    shortDescription: 'Over-ear, Bluetooth 5.3, 30-hour battery.',
    inStock: 40,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 24999, eurMinor: 27999 },
  },
  {
    // Edge case: low stock → concurrent orders for the last units.
    id: 'prod-4k-monitor',
    name: '27" 4K Monitor',
    shortDescription: 'IPS panel, USB-C with 90 W power delivery.',
    inStock: 2,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 39900, eurMinor: 44900 },
  },
  {
    // Edge case: single last unit.
    id: 'prod-desk-lamp',
    name: 'LED Desk Lamp',
    shortDescription: 'Dimmable, adjustable colour temperature.',
    inStock: 1,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 4999, eurMinor: 5699 },
  },
  {
    // Edge case: priced in GBP only → unavailable to EUR customers.
    id: 'prod-smart-plug-uk',
    name: 'Smart Plug (UK)',
    shortDescription: 'Wi-Fi plug with energy monitoring. UK sales only.',
    inStock: 100,
    allowSellingWhenOutOfStock: false,
    category: 'electronics',
    priceList: { gbpMinor: 1999 },
  },
  {
    // Edge case: priced in EUR only, and uncategorised.
    id: 'prod-linen-cushion',
    name: 'Irish Linen Cushion',
    shortDescription: 'Hand-finished linen cover with feather insert.',
    inStock: 30,
    allowSellingWhenOutOfStock: false,
    category: null,
    priceList: { eurMinor: 3500 },
  },
  {
    // Edge case: uncategorised → only "all products" coupons apply.
    id: 'prod-scented-candle',
    name: 'Scented Soy Candle',
    shortDescription: 'Cedar and bergamot, 45-hour burn time.',
    inStock: 60,
    allowSellingWhenOutOfStock: false,
    category: null,
    priceList: { gbpMinor: 1250, eurMinor: 1450 },
  },
];

export const customers: SeedCustomer[] = [
  {
    id: 'cust-alice',
    name: 'Alice Morgan',
    email: 'alice@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    completedOrdersCount: 0,
    abandonedOrdersCount: 0,
    discountCoupons: [
      { code: 'WELCOME10', expired: false, discountPercentage: 10, category: null },
      { code: 'FURNITURE20', expired: false, discountPercentage: 20, category: 'furniture' },
      { code: 'SPRING15', expired: true, discountPercentage: 15, category: null },
    ],
  },
  {
    id: 'cust-brian',
    name: 'Brian Kelly',
    email: 'brian@example.com',
    deliveryCountry: 'IE',
    orderCurrency: 'EUR',
    completedOrdersCount: 2,
    abandonedOrdersCount: 0,
    discountCoupons: [
      { code: 'TECH15', expired: false, discountPercentage: 15, category: 'electronics' },
      // Fractional percentage exercises basis-point maths.
      { code: 'SAVE12_5', expired: false, discountPercentage: 12.5, category: null },
      { code: 'SUMMER5', expired: true, discountPercentage: 5, category: null },
    ],
  },
  {
    // IE delivery paying in GBP: VAT from country, prices from currency.
    id: 'cust-ciara',
    name: 'Ciara Byrne',
    email: 'ciara@example.com',
    deliveryCountry: 'IE',
    orderCurrency: 'GBP',
    completedOrdersCount: 0,
    abandonedOrdersCount: 3,
    discountCoupons: [
      // 100% coupon → zero total, still goes through payment.
      { code: 'FREEBIE100', expired: false, discountPercentage: 100, category: null },
    ],
  },
  {
    // GB delivery paying in EUR, no coupons, non-zero counters.
    id: 'cust-david',
    name: 'David Shaw',
    email: 'david@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'EUR',
    completedOrdersCount: 5,
    abandonedOrdersCount: 1,
    discountCoupons: [],
  },
  {
    id: 'cust-emma',
    name: 'Emma Walsh',
    email: 'emma@example.com',
    deliveryCountry: 'GB',
    orderCurrency: 'GBP',
    completedOrdersCount: 0,
    abandonedOrdersCount: 0,
    discountCoupons: [{ code: 'DESK25', expired: false, discountPercentage: 25, category: 'furniture' }],
  },
];
