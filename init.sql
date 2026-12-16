CREATE TABLE IF NOT EXISTS customers (
    id INT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(100) NOT NULL,
    balance DECIMAL(12, 2) DEFAULT 1000000.00
);

CREATE TABLE IF NOT EXISTS products (
    id INT PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    price DECIMAL(12, 2) NOT NULL,
    stock INT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id SERIAL PRIMARY KEY,
    customer_id INT NOT NULL,
    product_id INT NOT NULL,
    qty INT NOT NULL,
    total_price DECIMAL(12, 2) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO products (id, name, price, stock) VALUES
(1, 'ThinkPad Mechanical Keyboard', 750000, 50),
(2, 'Wireless Ergonomic Mouse', 350000, 100),
(3, 'USB-C Hub 7-in-1', 450000, 75),
(4, '27-inch IPS Monitor', 2800000, 20)
ON CONFLICT (id) DO NOTHING;