import "dotenv/config";

import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import cookieParser from "cookie-parser";
import connectDB from "./config/db.js";
import { apiLimiter } from "./middleware/rateLimiter.js";
import { notFound, errorHandler } from "./middleware/errorMiddleware.js";
import { checkMaintenance } from "./middleware/maintenanceMiddleware.js";
import authRoutes from "./routes/authRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import { recoverStaleOrderSubmissions, syncActiveOrderStatuses } from "./controllers/orderController.js";
import serviceRoutes from "./routes/serviceRoutes.js";
import categoryRoutes from "./routes/categoryRoutes.js";
import noticeRoutes from "./routes/noticeRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import adminRoutes from "./routes/adminRoutes.js";
import chatRoutes from "./routes/chatRoutes.js";
import settingsRoutes from "./routes/settingsRoutes.js";

const app = express();
app.set("trust proxy", 1);
const PORT = process.env.PORT || 5000;

connectDB();

app.use(helmet());


const ALLOWED_ORIGINS = [
  "http://localhost:5173",
  "https://www.boostgurusmm.com",
  "https://boostgurusmm.com",
  ...(process.env.FRONTEND_URL || "").split(",")
]
  .map((origin) => origin.trim().replace(/\/$/, ""))
  .filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    const normalizedOrigin = origin?.replace(/\/$/, "");
    if (!normalizedOrigin || ALLOWED_ORIGINS.includes(normalizedOrigin)) {
      callback(null, true);
    } else {
      callback(new Error(`Not allowed by CORS: ${normalizedOrigin}`));
    }
  },
  credentials: true
}));


app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev"));
app.use("/api", apiLimiter);
app.use("/api", checkMaintenance);

app.get("/", (req, res) => {
  res.json({ success: true, message: "SMM Panel API is running", data: { version: "1.0.0" } });
});


app.use("/api/auth", authRoutes);
app.use("/api/user", userRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/services", serviceRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/notices", noticeRoutes);
app.use("/api/payment", paymentRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/settings", settingsRoutes);

app.use(notFound);
app.use(errorHandler);

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});

const orderRecoveryTimer = setInterval(async () => {
  try {
    const result = await recoverStaleOrderSubmissions();
    if (result.modifiedCount > 0) {
      console.warn(`Marked ${result.modifiedCount} interrupted order submission(s) for reconciliation.`);
    }
  } catch (error) {
    console.error("Order submission recovery check failed:", error.message);
  }
}, 60_000);
orderRecoveryTimer.unref?.();

const orderStatusSyncTimer = setInterval(async () => {
  try {
    const synced = await syncActiveOrderStatuses();
    if (synced > 0) console.log(`Checked ${synced} active order status(es).`);
  } catch (error) {
    console.error("Background order status sync failed:", error.message);
  }
}, 60_000);
orderStatusSyncTimer.unref?.();
