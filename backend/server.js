const express = require("express");
const cors = require("cors");
const crypto = require("crypto");
const db = require("./db");

const app = express();

// middleware
app.use(cors());
app.use(express.json());

const AUTH_USER = process.env.HISTORY_AUTH_USER || "admin";
const AUTH_PASS = process.env.HISTORY_AUTH_PASS || "admin123";
const activeTokens = new Map();

function createAuthToken() {
  return crypto.randomBytes(24).toString("hex");
}

function requireHistoryAuth(req, res, next) {
  const authHeader = req.headers.authorization || "";
  if (!authHeader.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const token = authHeader.slice(7);
  if (!activeTokens.has(token)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  next();
}

function normalizeServiceCodes(service) {
  if (Array.isArray(service)) {
    return service.map((item) => String(item).trim()).filter(Boolean);
  }

  return String(service || "")
    .split(/[+,]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

// test route
app.get("/", (req, res) => {
  res.send("Server is running");
});

app.post("/api/price", (req, res) => {
  const { cleaning, service } =
  req.body;
  let subtotal = 0;
  if (cleaning) {
    subtotal += 200; //cleaning price
  }
  if (service) {
    subtotal += 300; //service price

  }
  if (subtotal === 0){
    return
    res.status(400).json({error: "No option selected"});
  }

  const tax = subtotal * 0.18;
  const total = subtotal + tax;

  res.json({
    subtotal,
    tax,
    total,
  });
});

// ================= AUTH LOGIN =================
app.post("/auth/login", (req, res) => {
  const { username, password } = req.body || {};

  if (username !== AUTH_USER || password !== AUTH_PASS) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const token = createAuthToken();
  activeTokens.set(token, { username, createdAt: Date.now() });

  res.json({ token });
});

// ================= DELETE ORDER =================
app.delete("/order/:orderId", (req, res) => {
  const { orderId } = req.params;
  const query = "DELETE FROM orders WHERE order_id = ?";
  db.query(query, [orderId], (err) => {
    if (err) {
      console.log(err);
      return res.status(500).json({ error: "DB error" });
    }
    res.json({ success: true });
  });
});

// ================= UPDATE FINISHED STATUS =================
app.patch("/order-finished/:orderId", (req, res) => {
  const { orderId } = req.params;
  const { finished } = req.body;
  const query = "UPDATE orders SET finished = ? WHERE order_id = ?";
  db.query(query, [finished ? 1 : 0, orderId], (err) => {
    if (err) {
      console.log(err);
      return res.status(500).json({ error: "DB error" });
    }
    res.json({ success: true });
  });
});

// ================= CALCULATE API =================
app.post("/calculate", (req, res) => {
  console.log(req.body);
  const { type, service, serviceSelections } = req.body;

  const pricing = {
    2: { full: 200, mild: 100, touch: 80, oil: 350, engine: 500, brake: 300, battery: 250, general: 450 },
    4: { full: 300, mild: 200, touch: 150, oil: 700, engine: 1000, brake: 600, battery: 450, general: 850 }
  };

  const serviceCodes = normalizeServiceCodes(
    Array.isArray(serviceSelections) && serviceSelections.length > 0 ? serviceSelections : service
  );

  if (!pricing[type] || serviceCodes.length === 0) {
    return res.status(400).json({ error: "Invalid service/type" });
  }

  let subtotal = 0;
  for (const code of serviceCodes) {
    const amount = pricing[type][code];
    if (!amount) {
      return res.status(400).json({ error: "Invalid service/type" });
    }
    subtotal += amount;
  }

  if (subtotal <= 0) {
    return res.status(400).json({ error: "Invalid service/type" });
  }

  const tax = subtotal * 0.18;
  const total = subtotal + tax;

  res.json({ subtotal, tax, total });
});

// ================= SERVICE TIME =================
const serviceTime = {
  "2_full": 60,
  "2_mild": 30,
  "2_touch": 20,
  "2_oil": 45,
  "2_engine": 60,
  "2_brake": 45,
  "2_battery": 30,
  "2_general": 75,
  "4_full": 120,
  "4_mild": 60,
  "4_touch": 45,
  "4_oil": 60,
  "4_engine": 90,
  "4_brake": 75,
  "4_battery": 45,
  "4_general": 120
};

// ================= FORMAT TIME =================
function formatTime(minutes) {
  let hours = Math.floor(minutes / 60);
  let mins = minutes % 60;

  let ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;

  return `${hours}:${mins.toString().padStart(2, "0")} ${ampm}`;
}

// ================= GET NEXT AVAILABLE SLOT =================
function getNextAvailableSlot(type, service, duration, callback) {
  let serviceDate = new Date();
  serviceDate.setDate(serviceDate.getDate() + 1); // start from tomorrow

  const trySlot = () => {
    const dateStr = serviceDate.toISOString().split("T")[0];

    const selectQuery = "SELECT * FROM orders WHERE service_date = ? ORDER BY end_time ASC";
    db.query(selectQuery, [dateStr], (err, results) => {
      if (err) return callback(err);

      let currentTime = 9 * 60; // 9:00 AM

      for (let booking of results) {
        if (currentTime + duration <= booking.start_time) {
          // free slot found before this booking
          return callback(null, { serviceDate: dateStr, start: currentTime, end: currentTime + duration });
        }
        currentTime = Math.max(currentTime, booking.end_time);
      }

      // check remaining time till 7 PM
      if (currentTime + duration <= 19 * 60) {
        return callback(null, { serviceDate: dateStr, start: currentTime, end: currentTime + duration });
      }

      // day full → move to next day
      serviceDate.setDate(serviceDate.getDate() + 1);
      trySlot(); // recursive check
    });
  };

  trySlot();
}

// ================= BOOK API =================
app.post("/book", (req, res) => {
  const { subtotal, tax, total, type, service, serviceSelections, name, phone, company, model } = req.body;

  const serviceCodes = normalizeServiceCodes(
    Array.isArray(serviceSelections) && serviceSelections.length > 0 ? serviceSelections : service
  );

  let duration = 0;
  for (const code of serviceCodes) {
    const serviceDuration = serviceTime[`${type}_${code}`];
    if (!serviceDuration) {
      return res.status(400).json({ error: "Invalid service/type" });
    }
    duration += serviceDuration;
  }

  if (duration <= 0) {
    return res.status(400).json({ error: "Invalid service/type" });
  }

  const orderId = "ORD" + Math.floor(Math.random() * 100000);

  getNextAvailableSlot(type, service, duration, (err, slot) => {
    if (err) {
      console.log(err);
      return res.status(500).json({ error: "DB error" });
    }

    const insertQuery = `
      INSERT INTO orders 
      (order_id, name, phone, company, model, vehicle_type, service_type, subtotal, tax, total, start_time, end_time, service_date) 
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    db.query(insertQuery, [orderId, name, phone, company, model, type, service, subtotal, tax, total, slot.start, slot.end, slot.serviceDate], (err) => {
      if (err) {
        console.log(err);
        return res.status(500).json({ error: "Insert error" });
      }

      res.json({
        orderId,
        serviceDate: slot.serviceDate,
        startTime: formatTime(slot.start),
        endTime: formatTime(slot.end)
      });
    });
  });

  console.log(req.body);
});
// ================= SEARCH API =================
app.get("/search/:orderId", (req, res) => {
  const { orderId } = req.params;
  const query = "SELECT * FROM orders WHERE order_id = ?";
  
  db.query(query, [orderId], (err, results) => {
    if (err) {
      console.log(err);
      return res.status(500).json({ error: "DB error" });
    }
    if (results.length === 0) {
      return res.status(404).json({ error: "Order not found" });
    }

    const order = results[0];
    // convert MySQL DATE to local YYYY-MM-DD string
const date = new Date(order.service_date);
const year = date.getFullYear();
const month = (date.getMonth() + 1).toString().padStart(2, "0");
const day = date.getDate().toString().padStart(2, "0");

res.json({
  orderId: order.order_id,
  name: order.name,
  phone: order.phone,
  company: order.company,
  model: order.model,
  vehicleType: order.vehicle_type,
  serviceType: order.service_type,
  subtotal: order.subtotal,
  tax: order.tax,
  total: order.total,
  serviceDate: `${year}-${month}-${day}`,
  startTime: formatTime(order.start_time),
  endTime: formatTime(order.end_time)
});
  });
});

// ================= HISTORY API =================
app.get("/history/:phone", (req, res) => {
  const { phone } = req.params;
  const query = "SELECT * FROM orders WHERE phone = ? ORDER BY service_date DESC, start_time DESC";
  
  db.query(query, [phone], (err, results) => {
    if (err) {
      console.log(err);
      return res.status(500).json({ error: "DB error" });
    }

    const orders = results.map(order => {
      const date = new Date(order.service_date);
      const year = date.getFullYear();
      const month = (date.getMonth() + 1).toString().padStart(2, "0");
      const day = date.getDate().toString().padStart(2, "0");

      return {
        orderId: order.order_id,
        name: order.name,
        phone: order.phone,
        company: order.company,
        model: order.model,
        vehicleType: order.vehicle_type,
        serviceType: order.service_type,
        subtotal: order.subtotal,
        tax: order.tax,
        total: order.total,
        serviceDate: `${year}-${month}-${day}`,
        startTime: formatTime(order.start_time),
        endTime: formatTime(order.end_time),
        finished: !!order.finished
      };
    });

    res.json(orders);
  });
});

// ================= ALL ORDERS API (for authority) =================
app.get("/all-orders", requireHistoryAuth, (req, res) => {
  const query = "SELECT * FROM orders ORDER BY service_date DESC, start_time DESC";
  
  db.query(query, (err, results) => {
    if (err) {
      console.log(err);
      return res.status(500).json({ error: "DB error" });
    }

    const orders = results.map(order => {
      const date = new Date(order.service_date);
      const year = date.getFullYear();
      const month = (date.getMonth() + 1).toString().padStart(2, "0");
      const day = date.getDate().toString().padStart(2, "0");

      return {
        orderId: order.order_id,
        name: order.name,
        phone: order.phone,
        company: order.company,
        model: order.model,
        vehicleType: order.vehicle_type,
        serviceType: order.service_type,
        subtotal: order.subtotal,
        tax: order.tax,
        total: order.total,
        serviceDate: `${year}-${month}-${day}`,
        startTime: formatTime(order.start_time),
        endTime: formatTime(order.end_time)
      };
    });

    res.json(orders);
  });
});

// start server
app.listen(3000, () => {
  console.log("Server running on port 3000");
});