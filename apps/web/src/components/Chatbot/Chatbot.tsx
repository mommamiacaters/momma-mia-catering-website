import React, { useState, useEffect, useRef, useCallback } from "react";
import ServiceOptions from "./components/ServiceOptions";
import { supabase } from "../../lib/supabase";
import { SOCIAL_LINKS } from "../../constants";

interface Message {
  text: string;
  sender: "user" | "bot";
  id: number;
}

interface WebhookResponse {
  response?: string;
  status?: string;
  context?: Record<string, unknown>;
  intents?: string[];
  suggestions?: string[];
  leadScore?: {
    score: number;
    level: string;
    priority: string;
    reasoning: string;
  };
}

interface PublicChatSettings {
  enabled: boolean;
  bot_name?: string;
  greeting?: string;
}

interface ChatbotProps {
  webhookUrl?: string;
  className?: string;
}

const SERVICES_FAQ_RESPONSE = `Here's what Momma Mia Catering is all about!

📖 About Us
Momma Mia Catering brings homestyle cooking and warm hospitality to your events and everyday meals. Good food brings people together!

🍽️ Our Services
• Check-A-Lunch — Fresh, healthy lunch options delivered daily to your workplace or event
• Party Trays — Delicious assortments perfect for celebrations and gatherings
• Merienda Meals — Individual merienda boxes packed with flavor
• Catering Services — Full-service catering for weddings, corporate events, and special occasions
• Equipment Rental — Professional-grade catering equipment for rent

❓ FAQs
Q: How do I place an order?
A: Check-a-Lunch and Merienda Meals can be ordered and paid online — click "Start Order" to build your boxes. For everything else, click "Get A Quote"!

Q: How far in advance should I order?
A: We recommend ordering at least 48 hours in advance. For large events, please contact us 1-2 weeks ahead.

Q: Do you deliver?
A: Yes! We deliver within our service area. Contact us for delivery details.

Q: Can I customize my order?
A: Absolutely! We love working with you to create the perfect menu for your needs.

Feel free to type a message if you have more questions!`;

// The chatbot is served by the Supabase `chat` Edge Function (Gemini-backed),
// which replaced the old self-hosted n8n webhook. Same request/response shape.
const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string;

// One id per chat conversation. The server upserts the quote lead on it, so a
// conversation can never create more than one quote row. Kept in sessionStorage
// so a widget remount / page navigation in the same tab keeps the same id.
const CONVERSATION_KEY = "mm-chat-conversation-id";
const newConversationId = (): string => {
  try {
    const saved = sessionStorage.getItem(CONVERSATION_KEY);
    if (saved) return saved;
  } catch { /* storage blocked: fall through to an in-memory id */ }
  const id =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
          const r = (Math.random() * 16) | 0;
          return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
        });
  try { sessionStorage.setItem(CONVERSATION_KEY, id); } catch { /* ignore */ }
  return id;
};

// Public assistant settings (name, greeting, on/off). Fetched once per page
// load, on first open, and shared by every mount. A failed fetch is not cached
// so the next open retries; meanwhile the widget falls back to its defaults.
let publicSettingsPromise: Promise<PublicChatSettings | null> | null = null;
const loadPublicSettings = (): Promise<PublicChatSettings | null> => {
  if (!publicSettingsPromise) {
    publicSettingsPromise = (async () => {
      try {
        const { data, error } = await supabase.rpc("get_chat_public_settings");
        if (error || !data || typeof data !== "object" || Array.isArray(data)) {
          publicSettingsPromise = null;
          return null;
        }
        const d = data as Record<string, unknown>;
        return {
          enabled: d.enabled !== false,
          bot_name: typeof d.bot_name === "string" ? d.bot_name : undefined,
          greeting: typeof d.greeting === "string" ? d.greeting : undefined,
        };
      } catch {
        publicSettingsPromise = null;
        return null;
      }
    })();
  }
  return publicSettingsPromise;
};

const REQUEST_TIMEOUT_MS = 35_000;
const GENERIC_ERROR = "Oops! Something went wrong. Please try again in a moment.";

const Chatbot: React.FC<ChatbotProps> = ({
  webhookUrl = `${SUPABASE_URL}/functions/v1/chat`,
  className = "",
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [showBadge, setShowBadge] = useState(true);
  const [showQuickOptions, setShowQuickOptions] = useState(true);
  const [context, setContext] = useState<Record<string, unknown>>(() => ({
    conversationId: newConversationId(),
  }));
  const [showServiceSelection, setShowServiceSelection] = useState(false);
  const [publicSettings, setPublicSettings] = useState<PublicChatSettings | null>(null);
  // Quick-reply chips for the latest bot reply; cleared the moment the user sends anything.
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const settingsRequested = useRef(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const chatWidgetRef = useRef<HTMLDivElement>(null);
  const messageIdCounter = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const timedOutRef = useRef(false);

  const scrollToBottom = () => {
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }, 100);
  };

  const addMessage = (text: string, sender: "user" | "bot") => {
    const newMessage: Message = {
      text,
      sender,
      id: messageIdCounter.current++,
    };
    if (sender === "user") setSuggestions([]);
    setMessages((prev) => [...prev, newMessage]);
    scrollToBottom();
  };

  const toggleWidget = (e: React.MouseEvent) => {
    e.stopPropagation();
    const newIsOpen = !isOpen;
    setIsOpen(newIsOpen);
    if (newIsOpen) {
      setShowBadge(false);
      setTimeout(() => inputRef.current?.focus(), 300);
    }
  };

  const closeWidget = (e: React.MouseEvent) => {
    e.stopPropagation();
    setIsOpen(false);
  };

  const callWebhook = useCallback(
    async (message: string): Promise<WebhookResponse> => {
      // Cancel any in-flight request
      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      // A hung request must not leave the typing indicator spinning forever.
      timedOutRef.current = false;
      const timeout = setTimeout(() => {
        timedOutRef.current = true;
        controller.abort();
      }, REQUEST_TIMEOUT_MS);

      setIsLoading(true);

      try {
        const response = await fetch(webhookUrl, {
          method: "POST",
          mode: "cors",
          signal: controller.signal,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            // Supabase Edge Function gateway requires the anon key (publishable;
            // safe in the browser — RLS + the function's own guards are the boundary).
            apikey: SUPABASE_ANON_KEY,
            Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
          },
          body: JSON.stringify({
            message,
            context,
            timestamp: new Date().toISOString(),
          }),
        });

        if (!response.ok) {
          // The function answers 429 with a friendly `response`; show that, never
          // the raw HTTP error. Anything else falls through to the generic message.
          const errorText = await response.text().catch(() => "");
          if (response.status === 429) {
            try {
              const parsed = JSON.parse(errorText) as WebhookResponse;
              if (parsed.response) return parsed;
            } catch { /* not JSON */ }
          }
          throw new Error(
            `HTTP error! status: ${response.status}, message: ${errorText}`
          );
        }

        const responseText = await response.text();
        if (!responseText.trim()) {
          throw new Error("Empty response from server");
        }

        const data: WebhookResponse = JSON.parse(responseText);

        // Replace context with what the chat function returns (the widget holds
        // conversation state and replays it; the function echoes it back updated).
        if (data.context) {
          setContext(data.context);
        }

        return data;
      } catch (error) {
        if ((error as Error).name === "AbortError" && !timedOutRef.current) {
          throw error; // Cancelled by us (new request / unmount): don't log
        }
        console.error("Webhook call failed:", error);
        throw error;
      } finally {
        clearTimeout(timeout);
        setIsLoading(false);
        abortControllerRef.current = null;
      }
    },
    [webhookUrl, context]
  );

  const handleBotResponse = (data: WebhookResponse) => {
    if (data.status === "disabled") {
      setPublicSettings((prev) => ({ ...prev, enabled: false }));
    }
    if (data.status === "success" && data.response) {
      addMessage(data.response, "bot");
    } else if (data.response) {
      addMessage(data.response, "bot");
    } else {
      addMessage(
        "Sorry, I had trouble understanding that. Could you try asking again?",
        "bot"
      );
    }

    const chips = Array.isArray(data.suggestions)
      ? data.suggestions
          .filter((x): x is string => typeof x === "string" && x.trim() !== "")
          .slice(0, 4)
      : [];
    setSuggestions(chips);

    // Re-show quick options after quote is submitted
    if (data.context && (data.context as Record<string, unknown>).quoteSent === true) {
      setTimeout(() => setShowQuickOptions(true), 500);
    }
  };

  const handleWebhookError = (error: unknown) => {
    // Silently ignore requests we cancelled ourselves; a timeout is a real failure.
    if ((error as Error).name === "AbortError" && !timedOutRef.current) return;
    addMessage(GENERIC_ERROR, "bot");
  };

  const sendMessage = async () => {
    if (!inputValue.trim() || isLoading) return;

    const message = inputValue.trim();
    setInputValue("");
    setShowQuickOptions(false);
    addMessage(message, "user");

    setIsTyping(true);

    try {
      const data = await callWebhook(message);
      setIsTyping(false);
      handleBotResponse(data);
    } catch (error) {
      setIsTyping(false);
      handleWebhookError(error);
    }
  };

  const handleQuickOption = async (message: string) => {
    addMessage(message, "user");
    setShowQuickOptions(false);

    setIsTyping(true);

    try {
      const data = await callWebhook(message);
      setIsTyping(false);
      handleBotResponse(data);
    } catch (error) {
      setIsTyping(false);
      handleWebhookError(error);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  // Fetch the public assistant settings the first time the widget opens.
  useEffect(() => {
    if (!isOpen || settingsRequested.current) return;
    settingsRequested.current = true;
    let cancelled = false;
    void loadPublicSettings().then((s) => {
      if (cancelled) {
        settingsRequested.current = false;
        return;
      }
      if (s) setPublicSettings(s);
      else settingsRequested.current = false; // retry on next open
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const offline = publicSettings?.enabled === false;

  // Cancel in-flight requests on unmount
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  // Close widget when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        isOpen &&
        chatWidgetRef.current &&
        !chatWidgetRef.current.contains(event.target as Node) &&
        !(event.target as Element).closest("button[data-chat-toggle]")
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isOpen]);

  return (
    <div className={`fixed z-40 ${className}`}>
      {/* Chat Button */}
      <button
        onClick={toggleWidget}
        data-chat-toggle
        className={`fixed bottom-8 right-8 w-15 h-15 bg-gradient-to-br from-brand-primary to-brand-accent rounded-full border-none cursor-pointer shadow-lg shadow-brand-primary/40 transition-all duration-300 z-40 flex items-center justify-center text-white text-3xl hover:scale-110 hover:shadow-xl hover:shadow-brand-primary/50 active:scale-95 md:bottom-8 md:right-8 ${
          isOpen ? "max-md:hidden" : ""
        }`}
        style={{ width: "60px", height: "60px" }}
      >
        {isOpen ? (
          <i className="pi pi-times text-xl"></i>
        ) : (
          <i className="pi pi-comments text-xl"></i>
        )}
        {showBadge && !isOpen && (
          <div className="absolute -top-1 -right-1 bg-red-500 text-white rounded-full w-5 h-5 text-xs flex items-center justify-center font-bold animate-pulse">
            1
          </div>
        )}
      </button>

      {/* Chat Widget */}
      {isOpen && (
        <div
          ref={chatWidgetRef}
          className="fixed bottom-28 right-8 w-96 h-[600px] bg-white rounded-3xl shadow-2xl shadow-stone-700/20 border-2 border-brand-divider flex flex-col overflow-hidden z-40 chat-widget-animate md:w-96 md:h-[600px] md:bottom-28 md:right-8 max-md:fixed max-md:top-0 max-md:left-0 max-md:right-0 max-md:bottom-0 max-md:w-full max-md:h-full max-md:rounded-none max-md:border-none"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="bg-gradient-to-r from-brand-primary to-brand-accent p-5 text-white relative flex items-center justify-between">
            <div>
              <h2 className="text-xl mb-0.5 font-arvo">
                🍝 Momma Mia Catering
              </h2>
              <p className="text-sm opacity-90 font-poppins">
                {publicSettings?.bot_name
                  ? `${publicSettings.bot_name} · good food brings people together ❤️`
                  : "Good food brings people together ❤️"}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={closeWidget}
                className="bg-white/20 border-none text-white w-8 h-8 rounded-full cursor-pointer flex items-center justify-center text-xl transition-colors duration-300 hover:bg-white/30"
              >
                ×
              </button>
            </div>
          </div>

          {/* Messages */}
          <div className="flex-1 p-5 overflow-y-auto bg-brand-secondary flex flex-col gap-4">
            {/* Welcome Message */}
            {showQuickOptions && (
              <>
                <div className="text-center text-brand-text italic py-5 px-4 text-sm leading-relaxed bg-gradient-to-r from-brand-primary to-brand-accent bg-clip-text text-transparent font-arvo">
                  {publicSettings?.greeting ? (
                    publicSettings.greeting
                  ) : (
                    <>
                      👋 Hi! I'm here to help you with Momma Mia Catering!
                      <br />
                      Choose an option below to get started:
                    </>
                  )}
                </div>
                <div className="flex flex-col gap-2.5 mt-2.5 w-full animate-in fade-in duration-500">
                  <button
                    onClick={() => {
                      addMessage("I want to see your services and FAQs", "user");
                      setShowQuickOptions(false);
                      addMessage(SERVICES_FAQ_RESPONSE, "bot");
                    }}
                    className="bg-gradient-to-r from-brand-primary to-brand-accent text-white border-none py-3 px-6 rounded-3xl cursor-pointer text-sm font-medium transition-all duration-300 shadow-lg shadow-brand-primary/30 flex items-center gap-2 text-left hover:translate-y-[-2px] hover:shadow-xl hover:shadow-brand-primary/40 active:translate-y-0 font-poppins"
                  >
                    <span className="text-lg min-w-[20px]">📋</span>
                    <span>Services & FAQs</span>
                  </button>
                  <button
                    onClick={() => {
                      addMessage("I want to start an order", "user");
                      setShowQuickOptions(false);
                      addMessage(
                        "Great! Choose a service below to get started:",
                        "bot"
                      );
                      setShowServiceSelection(true);
                    }}
                    className="bg-gradient-to-r from-brand-primary to-brand-accent text-white border-none py-3 px-6 rounded-3xl cursor-pointer text-sm font-medium transition-all duration-300 shadow-lg shadow-brand-primary/30 flex items-center gap-2 text-left hover:translate-y-[-2px] hover:shadow-xl hover:shadow-brand-primary/40 active:translate-y-0 font-poppins"
                  >
                    <span className="text-lg min-w-[20px]">🛒</span>
                    <span>Start Order</span>
                  </button>
                  <button
                    onClick={() =>
                      handleQuickOption("I want to get a quote for my event")
                    }
                    className="bg-gradient-to-r from-brand-primary to-brand-accent text-white border-none py-3 px-6 rounded-3xl cursor-pointer text-sm font-medium transition-all duration-300 shadow-lg shadow-brand-primary/30 flex items-center gap-2 text-left hover:translate-y-[-2px] hover:shadow-xl hover:shadow-brand-primary/40 active:translate-y-0 font-poppins"
                  >
                    <span className="text-lg min-w-[20px]">💰</span>
                    <span>Get A Quote</span>
                  </button>
                </div>
              </>
            )}

            {/* Regular Messages */}
            {messages.map((message) => (
              <div
                key={message.id}
                className={`max-w-[85%] py-3 px-4 rounded-2xl text-sm leading-relaxed animate-in fade-in slide-in-from-bottom-2 duration-300 font-poppins ${
                  message.sender === "user"
                    ? "bg-gradient-to-r from-brand-primary to-brand-accent text-white self-end rounded-br-md"
                    : "bg-white text-brand-text self-start rounded-bl-md border border-brand-divider whitespace-pre-line"
                }`}
              >
                {message.text}
              </div>
            ))}

            {/* Quick-reply chips for the latest bot reply */}
            {!offline &&
              !isTyping &&
              suggestions.length > 0 &&
              messages[messages.length - 1]?.sender === "bot" && (
                <div
                  className="flex flex-wrap gap-2 self-start max-w-[95%]"
                  role="group"
                  aria-label="Suggested replies"
                >
                  {suggestions.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      disabled={isLoading}
                      onClick={() => void handleQuickOption(chip)}
                      className="min-h-[44px] px-4 py-2 rounded-full border-2 border-brand-primary bg-white text-brand-primary text-sm font-medium font-poppins text-left cursor-pointer transition-colors duration-200 hover:bg-brand-primary hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-primary focus-visible:ring-offset-2 disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              )}

            {/* Service Selection */}
            {showServiceSelection && (
              <div className="self-start w-full">
                <ServiceOptions addMessage={addMessage} />
              </div>
            )}

            {/* Typing Indicator */}
            {isTyping && (
              <div className="self-start py-3 px-4 bg-white rounded-2xl rounded-bl-md border border-brand-divider max-w-[85%]">
                <div className="flex gap-1">
                  <span className="w-2 h-2 rounded-full bg-brand-primary animate-bounce [animation-delay:0ms]"></span>
                  <span className="w-2 h-2 rounded-full bg-brand-primary animate-bounce [animation-delay:200ms]"></span>
                  <span className="w-2 h-2 rounded-full bg-brand-primary animate-bounce [animation-delay:400ms]"></span>
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          {offline ? (
            <div className="p-5 bg-white border-t border-brand-divider flex-shrink-0 text-sm font-poppins text-brand-text leading-relaxed">
              <p className="font-medium mb-1">Our assistant is taking a break.</p>
              <p>
                You can still reach us on{" "}
                <a
                  href={SOCIAL_LINKS.facebook}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-brand-primary underline font-medium"
                >
                  Facebook
                </a>{" "}
                or through our{" "}
                <a href="/contact" className="text-brand-primary underline font-medium">
                  contact page
                </a>
                . We'll get back to you soon!
              </p>
            </div>
          ) : (
          <div className="p-5 bg-white border-t border-brand-divider flex-shrink-0">
            <div className="flex gap-2.5 items-end">
              <textarea
                ref={inputRef}
                value={inputValue}
                onChange={(e) => setInputValue(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Type your message..."
                disabled={isLoading || isTyping}
                rows={1}
                maxLength={1000}
                className="flex-1 py-3 px-4 border-2 border-brand-divider rounded-3xl text-sm resize-none font-poppins h-11 min-h-11 max-h-11 transition-colors duration-300 text-brand-text overflow-hidden leading-tight focus:outline-none focus:border-brand-primary disabled:opacity-60"
                style={{ lineHeight: "1.2" }}
              />
              <button
                onClick={sendMessage}
                disabled={isLoading || isTyping}
                className="w-11 h-11 bg-gradient-to-r from-brand-primary to-brand-accent border-none rounded-full text-white cursor-pointer flex items-center justify-center transition-all duration-200 text-lg flex-shrink-0 hover:scale-105 hover:shadow-md hover:shadow-brand-primary/40 active:scale-95 disabled:opacity-60 disabled:cursor-not-allowed disabled:transform-none"
              >
                ➤
              </button>
            </div>
          </div>
          )}
        </div>
      )}
    </div>
  );
};

export default Chatbot;
