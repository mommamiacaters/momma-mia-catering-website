import React, { useRef, useState } from "react";
import { AlertCircle, ArrowRight, Loader2 } from "lucide-react";
import type { CheckoutFormData } from "../../../types";
import { sanitizeText, sanitizeEmail } from "../../../utils/validation";
import { detailError, todayInManila } from "../../../utils/checkoutDetails";

type FieldName = keyof CheckoutFormData;

// 16px on phones: iOS Safari zooms the page into any smaller input.
const INPUT_CLASS =
  "w-full px-4 py-2.5 min-h-11 border rounded-lg font-poppins text-base sm:text-sm focus:ring-1 focus:outline-none transition-colors";

/** Order matters: the first invalid one gets the focus on submit. */
const REQUIRED_FIELDS: FieldName[] = [
  "firstName",
  "lastName",
  "email",
  "phone",
  "deliveryDate",
  "deliveryAddress",
];

interface FieldProps {
  name: FieldName;
  label: string;
  required?: boolean;
  error?: string | null;
  children: (props: {
    id: string;
    name: FieldName;
    className: string;
    "aria-invalid": boolean;
    "aria-describedby": string | undefined;
    "aria-required": boolean;
  }) => React.ReactNode;
}

const Field: React.FC<FieldProps> = ({ name, label, required = false, error, children }) => {
  const id = `ck-${name}`;
  return (
    <div>
      <label
        htmlFor={id}
        className="block text-sm font-poppins font-medium text-brand-text mb-1.5"
      >
        {label}{" "}
        {required ? (
          <span className="text-red-500" aria-hidden="true">
            *
          </span>
        ) : (
          <span className="font-normal text-brand-text/70">(optional)</span>
        )}
      </label>
      {children({
        id,
        name,
        className: `${INPUT_CLASS} ${
          error
            ? "border-red-500 focus:border-red-500 focus:ring-red-500"
            : "border-brand-divider focus:border-brand-primary focus:ring-brand-primary"
        }`,
        "aria-invalid": !!error,
        "aria-describedby": error ? `${id}-error` : undefined,
        "aria-required": required,
      })}
      {error && (
        <p id={`${id}-error`} className="mt-1.5 font-poppins text-sm text-red-600">
          {error}
        </p>
      )}
    </div>
  );
};

interface Props {
  formData: CheckoutFormData;
  onChange: (data: CheckoutFormData) => void;
  onContinue: () => void;
  /** The live order-rules check is running. */
  isChecking: boolean;
  /** Why the last attempt to continue failed. */
  error: string | null;
}

const DeliveryStep: React.FC<Props> = ({ formData, onChange, onContinue, isChecking, error }) => {
  const formRef = useRef<HTMLFormElement>(null);
  // A field is only judged once the customer has left it (or tried to submit).
  const [touched, setTouched] = useState<Partial<Record<FieldName, boolean>>>({});
  const errorFor = (name: FieldName) => (touched[name] ? detailError(name, formData) : null);

  const handleInputChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    onChange({ ...formData, [name]: value });
  };

  const handleBlur = (
    e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name, value } = e.target;
    // Tabbing through an empty field isn't a mistake yet; submit catches it.
    if (value.trim()) setTouched((t) => ({ ...t, [name]: true }));
    if (name === "email") {
      onChange({ ...formData, [name]: sanitizeEmail(value) });
    } else if (name !== "deliveryDate" && name !== "deliveryTime") {
      onChange({ ...formData, [name]: sanitizeText(value) });
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isChecking) return;
    setTouched(Object.fromEntries(REQUIRED_FIELDS.map((f) => [f, true])));
    const firstBad = REQUIRED_FIELDS.find((f) => detailError(f, formData));
    if (firstBad) {
      formRef.current?.querySelector<HTMLElement>(`[name="${firstBad}"]`)?.focus();
      return;
    }
    onContinue();
  };

  return (
    // noValidate: our messages say how to fix the field, the browser's don't.
    <form ref={formRef} onSubmit={handleSubmit} noValidate className="space-y-5">
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 md:gap-4">
        <Field name="firstName" label="First name" required error={errorFor("firstName")}>
          {(p) => (
            <input
              {...p}
              type="text"
              autoComplete="given-name"
              value={formData.firstName}
              onChange={handleInputChange}
              onBlur={handleBlur}
            />
          )}
        </Field>
        <Field name="lastName" label="Last name" required error={errorFor("lastName")}>
          {(p) => (
            <input
              {...p}
              type="text"
              autoComplete="family-name"
              value={formData.lastName}
              onChange={handleInputChange}
              onBlur={handleBlur}
            />
          )}
        </Field>
      </div>

      <Field name="email" label="Email" required error={errorFor("email")}>
        {(p) => (
          <input
            {...p}
            type="email"
            autoComplete="email"
            value={formData.email}
            onChange={handleInputChange}
            onBlur={handleBlur}
          />
        )}
      </Field>

      <Field name="phone" label="Phone" required error={errorFor("phone")}>
        {(p) => (
          <input
            {...p}
            type="tel"
            autoComplete="tel"
            value={formData.phone}
            onChange={handleInputChange}
            onBlur={handleBlur}
          />
        )}
      </Field>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5 md:gap-4">
        <Field name="deliveryDate" label="Delivery date" required error={errorFor("deliveryDate")}>
          {(p) => (
            <input
              {...p}
              type="date"
              min={todayInManila()}
              value={formData.deliveryDate}
              onChange={handleInputChange}
              onBlur={handleBlur}
            />
          )}
        </Field>
        <Field name="deliveryTime" label="Preferred time">
          {(p) => (
            <input
              {...p}
              type="time"
              value={formData.deliveryTime}
              onChange={handleInputChange}
            />
          )}
        </Field>
      </div>

      <Field
        name="deliveryAddress"
        label="Delivery address"
        required
        error={errorFor("deliveryAddress")}
      >
        {(p) => (
          <input
            {...p}
            type="text"
            autoComplete="street-address"
            value={formData.deliveryAddress}
            onChange={handleInputChange}
            onBlur={handleBlur}
          />
        )}
      </Field>

      <Field name="specialRequests" label="Special requests">
        {(p) => (
          <textarea
            {...p}
            className={`${p.className} resize-none`}
            rows={3}
            value={formData.specialRequests}
            onChange={handleInputChange}
            onBlur={handleBlur}
          />
        )}
      </Field>

      {/* Beside the button that caused it: at the top of the form it was off
          screen on a phone, so a failed check looked like a dead button. */}
      {error && !isChecking && (
        <div role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 p-3">
          <AlertCircle size={16} className="mt-0.5 shrink-0 text-red-500" />
          <p className="font-poppins text-sm text-red-600">{error}</p>
        </div>
      )}

      <button
        type="submit"
        aria-disabled={isChecking}
        className={`w-full flex items-center justify-center gap-2.5 py-3.5 rounded-xl font-poppins font-semibold text-sm bg-gradient-to-r from-brand-primary to-brand-accent text-white shadow-lg shadow-brand-primary/25 transition-all ${
          isChecking
            ? "opacity-70 cursor-wait"
            : "hover:shadow-xl hover:-translate-y-0.5 active:scale-[0.98]"
        }`}
      >
        {isChecking ? (
          <>
            <Loader2 size={16} className="animate-spin" />
            Checking your order&hellip;
          </>
        ) : (
          <>
            Continue to Payment
            <ArrowRight size={16} />
          </>
        )}
      </button>
    </form>
  );
};

export default DeliveryStep;
