import Order from "../models/Order.js";
import mongoose from "mongoose";
import Service from "../models/Service.js";
import Transaction from "../models/Transaction.js";
import User from "../models/User.js";
import { getProvider } from "../providers/index.js";
import { ok, fail } from "../utils/apiResponse.js";

const calculateCharge = (rate, quantity) => Number(((rate * quantity) / 1000).toFixed(2));

const normalizeProviderStatus = (status, fallback = "pending") => {
  const value = String(status || "").toLowerCase();
  if (value.includes("complete")) return "completed";
  if (value.includes("process") || value.includes("progress")) return "processing";
  if (value.includes("cancel")) return "cancelled";
  if (value.includes("partial")) return "partial";
  return fallback;
};

export const recoverStaleOrderSubmissions = async () => {
  const cutoff = new Date(Date.now() - 5 * 60 * 1000);
  return Order.updateMany(
    { submissionState: "submitting", submissionStartedAt: { $lt: cutoff } },
    {
      $set: {
        submissionState: "unknown",
        submissionStartedAt: null,
        providerError: "Order submission was interrupted. Verify with the provider before retrying."
      }
    }
  );
};

let orderStatusSyncInFlight = null;

export const syncActiveOrderStatuses = async () => {
  if (orderStatusSyncInFlight) return orderStatusSyncInFlight;

  orderStatusSyncInFlight = (async () => {
    const now = new Date();
    const cutoff = new Date(now.getTime() - 3 * 60 * 1000);
    const dueOrders = await Order.find({
      providerOrderId: { $nin: ["", null] },
      status: { $nin: ["completed", "cancelled"] },
      $or: [{ lastSyncedAt: null }, { lastSyncedAt: { $lt: cutoff } }]
    }).select("_id").limit(50).lean();

    for (let index = 0; index < dueOrders.length; index += 10) {
      await Promise.all(dueOrders.slice(index, index + 10).map(async ({ _id }) => {
        const claimed = await Order.findOneAndUpdate(
          {
            _id,
            providerOrderId: { $nin: ["", null] },
            status: { $nin: ["completed", "cancelled"] },
            $or: [{ lastSyncedAt: null }, { lastSyncedAt: { $lt: cutoff } }]
          },
          { $set: { lastSyncedAt: now } },
          { new: true }
        ).populate("serviceId", "providerName");

        if (!claimed) return;
        const provider = getProvider(claimed.serviceId?.providerName);
        if (!provider) return;

        try {
          const providerStatus = await provider.getOrderStatus(claimed.providerOrderId);
          const startCount = Number(providerStatus.start_count);
          const remains = Number(providerStatus.remains);
          await Order.updateOne(
            { _id: claimed._id, status: { $nin: ["completed", "cancelled"] } },
            {
              $set: {
                status: normalizeProviderStatus(providerStatus.status, claimed.status),
                startCount: Number.isFinite(startCount) ? startCount : claimed.startCount,
                remains: Number.isFinite(remains) ? remains : claimed.remains,
                providerError: ""
              }
            }
          );
        } catch (error) {
          await Order.updateOne(
            { _id: claimed._id, status: { $nin: ["completed", "cancelled"] } },
            { $set: { providerError: `Status sync failed: ${error.message}` } }
          );
        }
      }));
    }

    return dueOrders.length;
  })().finally(() => {
    orderStatusSyncInFlight = null;
  });

  return orderStatusSyncInFlight;
};

export const createOrder = async (req, res, next) => {
  try {
    const { serviceId, link, quantity, requestId } = req.body;
    const service = await Service.findOne({ _id: serviceId, isActive: true });
    if (!service) return fail(res, 404, "Service not found");

    const numericQuantity = Number(quantity);
    if (numericQuantity < service.minOrder || numericQuantity > service.maxOrder) {
      return fail(res, 400, `Quantity must be between ${service.minOrder} and ${service.maxOrder}`);
    }

    await Order.init();
    let order = await Order.findOne({ userId: req.user._id, requestId });
    if (order) {
      const populatedOrder = await Order.findById(order._id).populate("serviceId", "name rate");
      return ok(res, "This order request was already received", { order: populatedOrder }, 200);
    }

    const charge = calculateCharge(service.rate, numericQuantity);
    const submissionState = service.providerName === "Manual" ? "manual" : "submitting";
    let balance;
    let alreadyExists = false;
    const session = await mongoose.startSession();

    try {
      await session.withTransaction(async () => {
        const existingOrder = await Order.findOne({ userId: req.user._id, requestId }).session(session);
        if (existingOrder) {
          order = existingOrder;
          balance = null;
          alreadyExists = true;
          return;
        }

        const updatedUser = await User.findOneAndUpdate(
          { _id: req.user._id, balance: { $gte: charge } },
          { $inc: { balance: -charge } },
          { new: true, session }
        );
        if (!updatedUser) {
          const error = new Error("INSUFFICIENT_BALANCE");
          error.code = "INSUFFICIENT_BALANCE";
          throw error;
        }

        order = new Order({
          requestId,
          userId: req.user._id,
          serviceId: service._id,
          link,
          quantity: numericQuantity,
          charge,
          status: "pending",
          remains: numericQuantity,
          submissionState,
          submissionStartedAt: submissionState === "submitting" ? new Date() : null
        });
        await order.save({ session });

        const debit = new Transaction({
          userId: req.user._id,
          type: "debit",
          amount: charge,
          method: "order",
          status: "success",
          reference: `ORDER-${order._id}`,
          meta: { orderId: order._id, serviceId: service._id, requestId }
        });
        await debit.save({ session });
        balance = updatedUser.balance;
      });
    } catch (error) {
      if (error.code === "INSUFFICIENT_BALANCE") return fail(res, 400, "Insufficient balance");
      if (error.code === 11000) {
        order = await Order.findOne({ userId: req.user._id, requestId });
        if (order) {
          const populatedOrder = await Order.findById(order._id).populate("serviceId", "name rate");
          return ok(res, "This order request was already received", { order: populatedOrder }, 200);
        }
      }
      return next(error);
    } finally {
      await session.endSession();
    }

    if (alreadyExists) {
      const populatedOrder = await Order.findById(order._id).populate("serviceId", "name rate");
      return ok(res, "This order request was already received", { order: populatedOrder }, 200);
    }

    if (order.submissionState === "submitting") {
      const provider = getProvider(service.providerName);
      if (!provider) {
        order.submissionState = "manual";
        order.submissionStartedAt = null;
        order.providerError = `Unknown provider "${service.providerName}". Order queued for manual processing.`;
        await order.save();
      } else {
        try {
          const providerResult = await provider.createOrder(service.providerServiceId, link, numericQuantity);
          const providerOrderId = String(providerResult?.order || providerResult?.id || "");
          if (!providerOrderId) {
            order.submissionState = "unknown";
            order.providerError = "Provider response did not include an order ID. Verify with the provider before retrying.";
          } else {
            order.providerOrderId = providerOrderId;
            order.status = normalizeProviderStatus(providerResult.status, "processing");
            order.submissionState = "submitted";
            order.providerError = "";
          }
          order.submissionStartedAt = null;
          await order.save();
        } catch (error) {
          if (/incorrect\s+service\s*id|invalid\s+service\s*id|service\s*id\s+(?:is\s+)?(?:invalid|incorrect|not\s+found)/i.test(error.message || "")) {
            const refundSession = await mongoose.startSession();
            try {
              await refundSession.withTransaction(async () => {
                const currentOrder = await Order.findById(order._id).session(refundSession);
                if (!currentOrder || currentOrder.refunded) return;

                const refundBalance = await User.updateOne(
                  { _id: currentOrder.userId },
                  { $inc: { balance: currentOrder.charge } },
                  { session: refundSession }
                );
                if (refundBalance.matchedCount !== 1) throw new Error("Could not refund the order charge");

                const refund = new Transaction({
                  userId: currentOrder.userId,
                  type: "deposit",
                  amount: currentOrder.charge,
                  method: "order_refund",
                  status: "success",
                  reference: `REFUND-ORDER-${currentOrder._id}`,
                  meta: { orderId: currentOrder._id }
                });
                await refund.save({ session: refundSession });
                currentOrder.status = "cancelled";
                currentOrder.submissionState = "rejected";
                currentOrder.submissionStartedAt = null;
                currentOrder.providerError = `Provider rejected service ID: ${error.message}`;
                currentOrder.refunded = true;
                await currentOrder.save({ session: refundSession });
              });
            } finally {
              await refundSession.endSession();
            }
            return fail(res, 502, `${provider.label} rejected the provider service ID. The order was cancelled and the charge was refunded.`);
          }

          order.submissionStartedAt = null;
          if (error.code === "PROVIDER_NOT_CONFIGURED") {
            order.submissionState = "manual";
            order.providerError = `${provider.label} API key is not configured. Order queued for manual processing.`;
          } else {
            order.submissionState = "unknown";
            order.providerError = `Provider submission result is unknown: ${error.message}. Verify with the provider before retrying.`;
          }
          await order.save();
        }
      }
    }

    const populatedOrder = await Order.findById(order._id).populate("serviceId", "name rate");
    ok(res, populatedOrder.providerError || "Order created successfully", { order: populatedOrder, balance }, 201);
  } catch (error) {
    next(error);
  }
};
// get my order controller 
export const getMyOrders = async (req, res, next) => {
  try {
    const page = Math.max(Number(req.query.page) || 1, 1);
    const limit = Math.min(Math.max(Number(req.query.limit) || 10, 1), 50);
    const search = req.query.search;
    const filter = { userId: req.user._id };

    if (search) {
      filter.$or = [
        { link: { $regex: search, $options: "i" } },
        { status: { $regex: search, $options: "i" } }
      ];
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .populate("serviceId", "name rate providerName")
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit),
      Order.countDocuments(filter)
    ]);

    const SYNC_INTERVAL_MS = 3 * 60 * 1000; // 3 minutes
    await Promise.all(
      orders
        .filter(o => o.providerOrderId && o.status !== "completed" && o.status !== "cancelled" &&
          (!o.lastSyncedAt || Date.now() - o.lastSyncedAt.getTime() > SYNC_INTERVAL_MS))
        .map(async (order) => {
          const provider = getProvider(order.serviceId?.providerName);
          if (!provider) return;
          try {
            const providerStatus = await provider.getOrderStatus(order.providerOrderId);
            order.status = normalizeProviderStatus(providerStatus.status, order.status);
            order.startCount = Number(providerStatus.start_count || order.startCount || 0);
            order.remains = Number(providerStatus.remains || order.remains || 0);
            order.lastSyncedAt = new Date();
            await order.save();
          } catch (error) {
            order.providerError = `Status sync failed: ${error.message}`;
            await order.save();
          }
        })
    );

    ok(res, "Orders fetched", { orders, total, page, pages: Math.ceil(total / limit) || 1 });
  } catch (error) {
    next(error);
  }
};

// get order by id controller 
export const getOrderById = async (req, res, next) => {
  try {
    const filter = { _id: req.params.id };
    if (req.user.role !== "admin") filter.userId = req.user._id;

    const order = await Order.findOne(filter).populate("serviceId", "name rate providerName").populate("userId", "name email");
    if (!order) return fail(res, 404, "Order not found");

    const SYNC_INTERVAL_MS = 4 * 60 * 1000; // 4 minutes
    const shouldSync =
      order.providerOrderId &&
      order.status !== "completed" &&
      order.status !== "cancelled" &&
      (!order.lastSyncedAt || Date.now() - order.lastSyncedAt.getTime() > SYNC_INTERVAL_MS);

    if (shouldSync) {
      const provider = getProvider(order.serviceId?.providerName);

      if (provider) {
        try {
          const providerStatus = await provider.getOrderStatus(order.providerOrderId);
          order.status = normalizeProviderStatus(providerStatus.status, order.status);
          order.startCount = Number(providerStatus.start_count || order.startCount || 0);
          order.remains = Number(providerStatus.remains || order.remains || 0);
          order.lastSyncedAt = new Date();
          await order.save();
        } catch (error) {
          order.providerError = `Status sync failed: ${error.message}`;
          await order.save();
        }
      }
    }

    ok(res, "Order fetched", { order });
  } catch (error) {
    next(error);
  }
}
