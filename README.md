# Distributed E-Commerce Monitor

Aplikasi web berbasis database terdistribusi untuk tugas DDBMS (Komputasi Paralel dan Terdistribusi).
Data pelanggan dibagi ke tiga shard PostgreSQL, katalog produk direplikasi ke semua node, dan satu replika melayani failover untuk shard-1. Semua komponen berjalan dengan Docker Compose.

**Penulis:** Salsabila Anggraina Putri (NIM 2330511032), Kelas 7A Teknik Informatika

## Arsitektur

| Komponen | Container | Port host | Peran |
|---|---|---|---|
| Web coordinator | `web_coordinator` | 3000 | Node.js + Express. Routing shard, scatter-gather, Saga, failover |
| Shard 1 | `shard1` | 5433 | PostgreSQL 15. Pelanggan dengan `id mod 3 = 0` |
| Shard 2 | `shard2` | 5434 | PostgreSQL 15. Pelanggan dengan `id mod 3 = 1` |
| Shard 3 | `shard3` | 5435 | PostgreSQL 15. Pelanggan dengan `id mod 3 = 2` |
| Replica 1 | `replica1` | 5436 | Salinan baris pelanggan milik shard-1 |

Strategi data:

- **customers**: sharding horizontal dengan kunci `customer_id` dan rumus `id mod N`.
- **orders**: dirancang mengikuti kunci `customer_id`, sama dengan customers.
- **products**: replikasi penuh. Setiap node menyimpan salinan identik dari `init.sql`.
- **replica-1**: coordinator menulis ke replica-1 bersama shard-1 saat seed dan transfer. Sinkronisasi berjalan di lapisan aplikasi, bukan streaming replication PostgreSQL.

## Struktur folder

```
DDBMS-Salsabila/
├── docker-compose.yml   # 3 shard, 1 replika, 1 coordinator
├── init.sql             # skema customers, products, orders + data produk
├── package.json
├── package-lock.json
├── server.js            # coordinator (API)
├── public/
│   └── index.html       # dasbor monitoring
└── README.md
```

## Prasyarat

- Docker dan Docker Compose (di WSL/Ubuntu atau Linux)
- Port 3000, 5433, 5434, 5435, dan 5436 bebas di host
- Opsional untuk benchmark: Node.js dan `npx autocannon`

## Cara menjalankan

1. Masuk ke folder projek.

   ```bash
   cd DDBMS-Salsabila
   ```

2. Pastikan Docker aktif.

   ```bash
   sudo service docker start
   docker --version
   ```

3. Nyalakan cluster. Perintah pertama mengunduh image PostgreSQL dan Node.

   ```bash
   sudo docker compose up -d
   ```

4. Cek status container. Lima container harus berstatus `Running`.

   ```bash
   sudo docker compose ps
   ```

5. Buka dasbor di <http://localhost:3000>, lalu klik **Seed 30 Customers**. Tombol ini mengisi 30 pelanggan dengan saldo Rp5.000.000 ke shard sesuai `id mod N`.

## Konfigurasi jumlah shard

Jumlah shard aktif diatur lewat variabel `ACTIVE_SHARDS` pada service `app` di `docker-compose.yml` (nilai 1, 2, atau 3).

```yaml
environment:
  ACTIVE_SHARDS: "3"
```

Setelah mengubah nilainya, jalankan ulang coordinator:

```bash
sudo docker compose up -d app
```

Mengubah jumlah shard menggeser hasil `id mod N`, tetapi baris lama tetap di shard lama. Untuk data yang bersih, hapus volume lalu seed ulang:

```bash
sudo docker compose down -v
sudo docker compose up -d
```

## Endpoint API

| Method | Path | Fungsi |
|---|---|---|
| POST | `/seed` | Mengisi 30 pelanggan ke shard sesuai `id mod N` (dan ke replica-1 untuk shard-1) |
| GET | `/customers/:id` | Query satu shard. Jika shard-1 mati, membaca dari replica-1 |
| GET | `/customers` | Scatter-gather: `SELECT` ke semua shard, hasil digabung dan diurutkan |
| GET | `/products` | Katalog produk dari node pertama yang hidup |
| GET | `/analytics/summary` | Agregasi lintas shard: total pelanggan, saldo, pesanan, pendapatan |
| POST | `/transfer` | Transfer saldo lintas shard dengan Saga. Body: `{ "fromId", "toId", "amount" }` |

Contoh:

```bash
curl http://localhost:3000/customers/7
curl -X POST http://localhost:3000/transfer \
  -H "Content-Type: application/json" \
  -d '{"fromId":1,"toId":2,"amount":250000}'
```

## Skenario pengujian

**Transfer lintas shard (Saga).** Di dasbor, isi ID Pengirim 1, ID Penerima 2, nominal 250000, lalu klik **Eksekusi Transfer**. Respons berstatus `COMMITTED` dengan rute `shard-2 -> shard-3`.

**Rollback.** Klik **Uji Gagal & Rollback**. Transfer ke pelanggan 999 (tidak ada) gagal pada langkah kredit. Coordinator mengembalikan saldo pengirim dan merespons `ROLLED_BACK (SAGA COMPENSATION)`.

**Failover.**

```bash
sudo docker stop shard1
```

Klik **Uji ID 3 (Failover)** di dasbor. Customer 3 berada di shard-1, sehingga respons memuat `source: replica-1 (FAILOVER)`. Nyalakan shard-1 kembali setelah pengujian:

```bash
sudo docker start shard1
```

**Benchmark.** Jalankan untuk tiap konfigurasi `ACTIVE_SHARDS` (3, 2, 1):

```bash
npx autocannon -c 20 -d 15 http://localhost:3000/customers/7
npx autocannon -c 20 -d 15 http://localhost:3000/customers
npx autocannon -c 20 -d 15 http://localhost:3000/products
```

Catat Req/Sec rata-rata, Latency rata-rata, dan Latency p99.

## Batasan

- Hanya shard-1 yang punya replika. Jika shard-2 atau shard-3 mati, `GET /customers/:id` untuk pelanggan di shard itu mengembalikan 503 dan transfer yang melibatkan shard itu berstatus `ABORTED`.
- Saga tidak memberi isolasi, dan aplikasi belum menyimpan log saga. Jika shard asal mati setelah debit, kompensasi bisa gagal.
- Query scatter-gather mengembalikan hasil parsial saat ada shard yang mati.
- Semua container berjalan di satu mesin, jadi benchmark mengukur overhead fan-out, bukan tambahan kapasitas perangkat keras.
- Kredensial database (`admin` / `secret`) ditulis langsung di `docker-compose.yml` dan `server.js` untuk keperluan tugas. Jangan memakainya di produksi.
