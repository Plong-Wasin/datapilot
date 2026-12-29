-- A small shop with Thai and English names. Order dates end today and reach back 14 months,
-- so a question about "last month" always has an answer.
create schema shop;
comment on schema shop is 'Online shop sample data';

create table shop.categories (
  id integer primary key,
  name_th text not null,
  name_en text not null
);
comment on table shop.categories is 'Product categories (หมวดหมู่สินค้า)';

create table shop.products (
  id integer primary key,
  category_id integer not null references shop.categories (id),
  sku text not null unique,
  name_th text not null,
  name_en text not null,
  price numeric(10, 2) not null,
  is_active boolean not null default true
);
comment on table shop.products is 'Products on sale (สินค้า)';
comment on column shop.products.price is 'Current list price in Thai baht';

create table shop.customers (
  id integer primary key,
  name text not null,
  province text not null,
  joined_on date not null
);
comment on table shop.customers is 'Customers (ลูกค้า). Names are made up.';

create table shop.orders (
  id integer primary key,
  customer_id integer not null references shop.customers (id),
  ordered_at timestamptz not null,
  status text not null check (status in ('pending', 'paid', 'shipped', 'cancelled')),
  shipping_fee numeric(10, 2) not null
);
comment on table shop.orders is 'Customer orders (คำสั่งซื้อ)';
comment on column shop.orders.status is 'pending, paid, shipped or cancelled. A sale counts paid and shipped.';

create table shop.order_items (
  order_id integer not null references shop.orders (id),
  product_id integer not null references shop.products (id),
  quantity integer not null check (quantity > 0),
  unit_price numeric(10, 2) not null,
  primary key (order_id, product_id)
);
comment on table shop.order_items is 'Lines of an order (รายการสินค้าในคำสั่งซื้อ)';
comment on column shop.order_items.unit_price is 'Price in baht at the time of the order';

insert into shop.categories values
  (1, 'ข้าวและธัญพืช', 'Rice and grains'),
  (2, 'ผลไม้อบแห้ง', 'Dried fruit'),
  (3, 'เครื่องดื่ม', 'Drinks'),
  (4, 'ผ้าและเครื่องแต่งกาย', 'Textiles and clothing'),
  (5, 'ของใช้ในบ้าน', 'Home goods');

insert into shop.products (id, category_id, sku, name_th, name_en, price) values
  (1, 1, 'RICE-01', 'ข้าวหอมมะลิ 5 กก.', 'Jasmine rice 5 kg', 220),
  (2, 1, 'RICE-02', 'ข้าวไรซ์เบอร์รี่ 1 กก.', 'Riceberry 1 kg', 95),
  (3, 1, 'RICE-03', 'ข้าวเหนียวเขาวง 2 กก.', 'Khao Wong sticky rice 2 kg', 130),
  (4, 2, 'FRUT-01', 'มะม่วงอบแห้ง', 'Dried mango', 120),
  (5, 2, 'FRUT-02', 'ทุเรียนทอดกรอบ', 'Durian chips', 180),
  (6, 2, 'FRUT-03', 'กล้วยตาก', 'Sun-dried banana', 65),
  (7, 3, 'DRNK-01', 'กาแฟดอยช้าง', 'Doi Chang coffee', 250),
  (8, 3, 'DRNK-02', 'ชาอู่หลง', 'Oolong tea', 160),
  (9, 3, 'DRNK-03', 'น้ำผึ้งดอกลำไย', 'Longan honey', 190),
  (10, 4, 'CLTH-01', 'ผ้าขาวม้า', 'Loincloth (pha khao ma)', 140),
  (11, 4, 'CLTH-02', 'ผ้าไหมมัดหมี่', 'Mudmee silk', 1250),
  (12, 4, 'CLTH-03', 'เสื้อม่อฮ่อม', 'Indigo cotton shirt', 320),
  (13, 5, 'HOME-01', 'สบู่สมุนไพร', 'Herbal soap', 45),
  (14, 5, 'HOME-02', 'กระเป๋าสานกระจูด', 'Krajood woven bag', 390),
  (15, 5, 'HOME-03', 'ชามเบญจรงค์', 'Benjarong bowl', 560);

insert into shop.customers
select i,
  (array['สมชาย', 'สมหญิง', 'อนันต์', 'กมลา', 'วิชัย', 'Nina', 'David', 'Mali'])[1 + i % 8] || ' ' || i,
  (array['กรุงเทพมหานคร', 'เชียงใหม่', 'ขอนแก่น', 'ภูเก็ต', 'ชลบุรี', 'สงขลา'])[1 + i % 6],
  current_date - (430 + i % 200)
from generate_series(1, 200) as i;

-- About five orders a day, spread by arithmetic so that every install holds the same shop.
insert into shop.orders
select i,
  1 + (i * 37) % 200,
  date_trunc('day', now()) - make_interval(months => 14)
    + (date_trunc('day', now()) - (date_trunc('day', now()) - make_interval(months => 14)))
      * ((i - 1)::double precision / 2200)
    + make_interval(mins => 480 + (i * 53) % 720),
  case when i % 17 = 0 then 'cancelled' when i > 2190 then 'pending'
       when i % 5 = 0 then 'paid' else 'shipped' end,
  case when i % 4 = 0 then 0 else 40 end
from generate_series(1, 2200) as i;

insert into shop.order_items
select o.id, p.id, 1 + (o.id + n) % 3, p.price
from shop.orders o
cross join lateral generate_series(0, o.id % 3) as n
join shop.products p on p.id = 1 + (o.id * 7 + n * 4) % 15;
