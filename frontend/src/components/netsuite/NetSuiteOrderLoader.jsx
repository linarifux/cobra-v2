import React from "react";
import { Loader2 } from "lucide-react";

const ACTION_MESSAGES = {
  loading: "Loading NetSuite Order...",
  importing: "Importing to COBRA...",
  updating: "Syncing Changes to NetSuite...",
  fulfilling: "Creating Item Fulfillment in NetSuite...",
  deleting: "Removing Record from NetSuite...",
};

export default function NetSuiteOrderLoader({
  isProcessing = false,
  action = "",
  message = "",
  subMessage = "",
}) {
  const displayText =
    message ||
    ACTION_MESSAGES[action] ||
    (isProcessing ? "Importing to COBRA..." : "Loading NetSuite Data...");

  return (
    <div
      className="h-full flex items-center justify-center min-h-[600px]"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col items-center gap-3 text-slate-400 text-center px-4">
        <Loader2 className="animate-spin text-brand-gold" size={32} />
        <p className="text-xs font-black uppercase tracking-widest text-slate-600">
          {displayText}
        </p>
        {subMessage && (
          <p className="text-[11px] font-medium text-slate-400 max-w-xs">
            {subMessage}
          </p>
        )}
      </div>
    </div>
  );
}