import React from "react";
import { Link } from "react-router-dom";
import CopyButton from "../../../components/ui/CopyButton";
import type { PaymentMethod } from "../../../types";

export interface ConfirmedOrder {
  orderRef: string;
  email: string;
  method: PaymentMethod;
}

/**
 * The end of checkout. It stays until the customer leaves: the order reference
 * is the one thing they need from this page, so it must not disappear on a timer.
 */
const OrderConfirmation: React.FC<{ order: ConfirmedOrder }> = ({ order }) => (
  <div className="min-h-screen bg-brand-secondary flex items-center justify-center px-4 py-10">
    <div className="bg-white rounded-2xl shadow-lg p-8 md:p-12 max-w-lg w-full text-center">
      <svg
        viewBox="0 0 80 80"
        className="mx-auto mb-6 h-20 w-20 text-green-600"
        fill="none"
        stroke="currentColor"
        strokeWidth={5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        {/* pathLength=1 lets one keyframe draw any path. With reduced motion the
            animation never runs and the finished tick is simply there. */}
        <circle
          cx="40"
          cy="40"
          r="36"
          pathLength={1}
          strokeDasharray={1}
          transform="rotate(-90 40 40)"
          className="motion-safe:animate-draw-circle"
        />
        <path
          d="M25 41l10 10 20-21"
          pathLength={1}
          strokeDasharray={1}
          className="motion-safe:animate-draw-tick"
        />
      </svg>

      <h1 className="font-arvo font-bold text-2xl md:text-3xl text-brand-text mb-5 [text-wrap:balance]">
        Thank you for your order!
      </h1>

      <div className="mb-6 rounded-xl bg-brand-secondary/60 px-4 py-4">
        <p className="font-poppins text-sm text-brand-text/70">Order reference</p>
        <p className="mb-3 font-poppins text-2xl font-semibold tracking-wide text-brand-text tabular-nums">
          {order.orderRef}
        </p>
        <CopyButton value={order.orderRef} label="Copy reference" />
      </div>

      <p className="font-poppins text-brand-text/70 text-sm mb-2">
        {order.method === "paypal"
          ? "Your payment went through and your order is confirmed."
          : "We have your payment receipt and will check it shortly."}
      </p>
      <p className="font-poppins text-brand-text/70 text-sm mb-8">
        We&rsquo;re emailing the details to{" "}
        <span className="font-medium text-brand-text break-words">{order.email}</span>. Our team
        will reach out about your delivery.
      </p>

      <div className="flex flex-col sm:flex-row gap-3 justify-center">
        <Link
          to="/meals"
          className="inline-flex min-h-11 items-center justify-center px-6 bg-brand-primary text-white font-poppins font-semibold text-sm rounded-xl hover:bg-brand-primary/90 transition-colors"
        >
          Back to home
        </Link>
        <Link
          to="/contact"
          className="inline-flex min-h-11 items-center justify-center px-6 border border-brand-divider text-brand-text font-poppins font-medium text-sm rounded-xl hover:bg-brand-secondary transition-colors"
        >
          Contact us
        </Link>
      </div>
    </div>
  </div>
);

export default OrderConfirmation;
