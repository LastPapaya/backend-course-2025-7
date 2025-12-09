require("dotenv").config();

const express = require("express");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const swaggerUi = require("swagger-ui-express");
const { Pool } = require("pg");

// ---- Налаштування з .env 

const HOST = process.env.HOST || "0.0.0.0";
const PORT = Number(process.env.PORT || 3000);
const CACHE_DIR = process.env.CACHE_DIR || "cache";

if (!fs.existsSync(CACHE_DIR)) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
}

// ---- Підключення до PostgreSQL ----

const pool = new Pool({
  host: process.env.DB_HOST || "localhost",
  port: Number(process.env.DB_PORT || 5432),
  user: process.env.DB_USER || "postgres",
  password: process.env.DB_PASSWORD || "password",
  database: process.env.DB_NAME || "postgres"
});

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS inventory (
      id SERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      photo_filename TEXT
    );
  `);
  console.log("DB initialized");
}

// ---- Express + middleware ----

const app = express();

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const storage = multer.diskStorage({
  destination(req, file, cb) {
    cb(null, CACHE_DIR);
  },
  filename(req, file, cb) {
    cb(null, Date.now() + "-" + file.originalname);
  }
});

const upload = multer({ storage });

// ---- Допоміжні функції ----

function makeItemResponse(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    photoUrl: row.photo_filename ? `/inventory/${row.id}/photo` : null
  };
}

async function findItemById(id) {
  const result = await pool.query("SELECT * FROM inventory WHERE id = $1", [
    Number(id)
  ]);
  return result.rows[0] || null;
}

// ---- Маршрути API ----

// POST /register — створення нового елемента
app.post("/register", upload.single("photo"), async (req, res) => {
  try {
    const { inventory_name, description } = req.body;

    if (!inventory_name || inventory_name.trim() === "") {
      return res.status(400).send("inventory_name is required");
    }

    const photoFilename = req.file ? req.file.filename : null;

    const result = await pool.query(
      "INSERT INTO inventory (name, description, photo_filename) VALUES ($1, $2, $3) RETURNING *",
      [inventory_name.trim(), (description || "").trim(), photoFilename]
    );

    const item = result.rows[0];
    res.status(201).json(makeItemResponse(item));
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// GET /inventory — всі елементи
app.get("/inventory", async (req, res) => {
  try {
    const result = await pool.query("SELECT * FROM inventory ORDER BY id ASC");
    res.json(result.rows.map(makeItemResponse));
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// GET /inventory/:id — один елемент
app.get("/inventory/:id", async (req, res) => {
  try {
    const item = await findItemById(req.params.id);
    if (!item) {
      return res.status(404).send("Not found");
    }
    res.json(makeItemResponse(item));
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// PUT /inventory/:id — оновлення полів name/description (JSON)
app.put("/inventory/:id", async (req, res) => {
  try {
    const item = await findItemById(req.params.id);
    if (!item) {
      return res.status(404).send("Not found");
    }

    const { name, description } = req.body;

    const newName =
      typeof name === "string" && name.trim() !== "" ? name.trim() : item.name;
    const newDescription =
      typeof description === "string" && description.trim() !== ""
        ? description.trim()
        : item.description;

    const result = await pool.query(
      "UPDATE inventory SET name = $1, description = $2 WHERE id = $3 RETURNING *",
      [newName, newDescription, item.id]
    );

    res.json(makeItemResponse(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// GET /inventory/:id/photo — отримати фото
app.get("/inventory/:id/photo", async (req, res) => {
  try {
    const item = await findItemById(req.params.id);
    if (!item || !item.photo_filename) {
      return res.status(404).send("Not found");
    }

    const filePath = path.join(CACHE_DIR, item.photo_filename);

    if (!fs.existsSync(filePath)) {
      return res.status(404).send("Not found");
    }

    res.setHeader("Content-Type", "image/jpeg");
    res.sendFile(path.resolve(filePath));
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// PUT /inventory/:id/photo — оновити фото
app.put("/inventory/:id/photo", upload.single("photo"), async (req, res) => {
  try {
    const item = await findItemById(req.params.id);
    if (!item) {
      return res.status(404).send("Not found");
    }

    if (!req.file) {
      return res.status(400).send("No photo uploaded");
    }

    const result = await pool.query(
      "UPDATE inventory SET photo_filename = $1 WHERE id = $2 RETURNING *",
      [req.file.filename, item.id]
    );

    res.json(makeItemResponse(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// DELETE /inventory/:id — видалити елемент
app.delete("/inventory/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const result = await pool.query(
      "DELETE FROM inventory WHERE id = $1 RETURNING *",
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).send("Not found");
    }

    res.json(makeItemResponse(result.rows[0]));
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// HTML форми
app.get("/RegisterForm.html", (req, res) => {
  res.sendFile(path.resolve("RegisterForm.html"));
});

app.get("/SearchForm.html", (req, res) => {
  res.sendFile(path.resolve("SearchForm.html"));
});

// POST /search — пошук по id (форма x-www-form-urlencoded)
app.post("/search", async (req, res) => {
  try {
    const { id, has_photo, includePhoto } = req.body;
    const item = await findItemById(id);

    if (!item) {
      return res.status(404).send("Not found");
    }

    const includePhotoFlag = has_photo || includePhoto;

    const result = {
      id: item.id,
      name: item.name,
      description: item.description
    };

    if (includePhotoFlag) {
      result.photoUrl = `/inventory/${item.id}/photo`;
    }

    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).send("Internal server error");
  }
});

// ---- Swagger (той самий, тільки host/port з .env) ----

const swaggerDocument = {
  openapi: "3.0.0",
  info: {
    title: "Inventory Service API",
    version: "1.0.0",
    description: "Simple inventory service for lab 7 (Docker + DB)"
  },
  servers: [
    {
      url: 'http://127.0.0.1:3000'
    }
  ],
  paths: {
    "/register": {
      post: {
        summary: "Register new inventory item",
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                properties: {
                  inventory_name: { type: "string" },
                  description: { type: "string" },
                  photo: {
                    type: "string",
                    format: "binary"
                  }
                },
                required: ["inventory_name"]
              }
            }
          }
        },
        responses: {
          201: { description: "Created" },
          400: { description: "Bad Request" }
        }
      }
    },
    "/inventory": {
      get: {
        summary: "Get all inventory items",
        responses: {
          200: { description: "OK" }
        }
      }
    },
    "/inventory/{id}": {
      get: {
        summary: "Get inventory item by ID",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" }
          }
        ],
        responses: {
          200: { description: "OK" },
          404: { description: "Not Found" }
        }
      },
      put: {
        summary: "Update inventory item",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" }
          }
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  name: { type: "string" },
                  description: { type: "string" }
                }
              }
            }
          }
        },
        responses: {
          200: { description: "OK" },
          404: { description: "Not Found" }
        }
      },
      delete: {
        summary: "Delete inventory item",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" }
          }
        ],
        responses: {
          200: { description: "OK" },
          404: { description: "Not Found" }
        }
      }
    },
    "/inventory/{id}/photo": {
      get: {
        summary: "Get inventory photo",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" }
          }
        ],
        responses: {
          200: { description: "OK" },
          404: { description: "Not Found" }
        }
      },
      put: {
        summary: "Update inventory photo",
        parameters: [
          {
            name: "id",
            in: "path",
            required: true,
            schema: { type: "integer" }
          }
        ],
        requestBody: {
          required: true,
          content: {
            "multipart/form-data": {
              schema: {
                type: "object",
                properties: {
                  photo: {
                    type: "string",
                    format: "binary"
                  }
                },
                required: ["photo"]
              }
            }
          }
        },
        responses: {
          200: { description: "OK" },
          404: { description: "Not Found" }
        }
      }
    },
    "/RegisterForm.html": {
      get: {
        summary: "HTML form for registration",
        responses: {
          200: { description: "OK" }
        }
      }
    },
    "/SearchForm.html": {
      get: {
        summary: "HTML form for search",
        responses: {
          200: { description: "OK" }
        }
      }
    },
    "/search": {
      post: {
        summary: "Search inventory item by ID",
        requestBody: {
          required: true,
          content: {
            "application/x-www-form-urlencoded": {
              schema: {
                type: "object",
                properties: {
                  id: { type: "integer" },
                  has_photo: { type: "string" },
                  includePhoto: { type: "string" }
                },
                required: ["id"]
              }
            }
          }
        },
        responses: {
          200: { description: "OK" },
          404: { description: "Not Found" }
        }
      }
    }
  }
};

app.use("/docs", swaggerUi.serve, swaggerUi.setup(swaggerDocument));

// 405 для всього іншого
app.use((req, res) => {
  res.status(405).send("Method not allowed");
});

// ---- Старт: спочатку ініціалізуємо БД, потім слухаємо порт ----

initDb()
  .then(() => {
    app.listen(PORT, HOST, () => {
      console.log(`Server listening at http://${HOST}:${PORT}`);
    });
  })
  .catch((err) => {
    console.error("DB init error:", err);
    process.exit(1);
  });
