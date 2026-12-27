import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import {
	type FormEvent,
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

type Diet = "veg" | "jain" | "eggetarian" | "nonveg";

type Profile = {
	name: string | null;
	address: string | null;
	city: string;
	diet: Diet;
	allergens: string[];
	budget_inr: number;
};

type ChatRecord = {
	id: string | null;
	messages: UIMessage[];
	pending_confirmation?: boolean;
};

type Cart = {
	restaurant: { name: string; is_open: boolean } | null;
	items: Array<{
		dish_id: string;
		name: string;
		quantity: number;
		unit_price_inr: number;
		line_total_inr: number;
		spice_level: number | null;
	}>;
	total_inr: number;
	budget_cap_inr: number;
	eta_min: number | null;
};

type Notice = { kind: "error" | "success"; text: string };

type SpeechRecognitionAlternativeLike = {
	transcript: string;
	confidence?: number;
};

type SpeechRecognitionResultLike =
	ArrayLike<SpeechRecognitionAlternativeLike> & {
		isFinal: boolean;
	};

type SpeechRecognitionEventLike = {
	results: ArrayLike<SpeechRecognitionResultLike>;
};

type SpeechRecognitionErrorLike = { error: string };

type SpeechRecognitionLike = {
	lang: string;
	continuous: boolean;
	interimResults: boolean;
	maxAlternatives: number;
	onstart: (() => void) | null;
	onresult: ((event: SpeechRecognitionEventLike) => void) | null;
	onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
	onend: (() => void) | null;
	start: () => void;
	stop: () => void;
	abort: () => void;
};

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type SpeechRecognitionWindow = Window & {
	SpeechRecognition?: SpeechRecognitionConstructor;
	webkitSpeechRecognition?: SpeechRecognitionConstructor;
};

const emptyCart: Cart = {
	restaurant: null,
	items: [],
	total_inr: 0,
	budget_cap_inr: 0,
	eta_min: null,
};

const quickQuestions = [
	"Suggest something spicy under ₹300",
	"What can I get in 30 minutes?",
	"Show the top-rated restaurants open now",
	"What's in my cart?",
	"Where is my order?",
	"Cancel my latest order",
];

// Mirrors server approval phrases only to gate low-confidence voice transcripts.
const spokenApprovalPhrases = new Set([
	"yes",
	"yes please",
	"yes, please",
	"yes place the order",
	"yes, place the order",
	"confirm",
	"haan",
	"place it",
]);

async function request<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, {
		...init,
		credentials: "same-origin",
		headers: {
			...(init?.body ? { "content-type": "application/json" } : {}),
			...init?.headers,
		},
	});
	if (!response.ok) {
		const payload: unknown = await response.json().catch(() => null);
		const message =
			isRecord(payload) && typeof payload.message === "string"
				? payload.message
				: "The request could not be completed.";
		throw new Error(message);
	}
	if (response.status === 204) {
		return undefined as T;
	}
	return (await response.json()) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function money(value: number): string {
	return new Intl.NumberFormat("en-IN", {
		style: "currency",
		currency: "INR",
		maximumFractionDigits: 0,
	}).format(value);
}

function isApprovalPhrase(text: string): boolean {
	const normalized = text
		.trim()
		.toLowerCase()
		.replace(/[.!?]+$/, "")
		.replace(/\s+/g, " ");
	return spokenApprovalPhrases.has(normalized);
}

function App() {
	const [profile, setProfile] = useState<Profile | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	const loadProfile = useCallback(async () => {
		try {
			const current = await request<Profile>("/api/profile");
			setProfile(current);
			setError(null);
		} catch (cause) {
			if (
				cause instanceof Error &&
				cause.message === "Authentication required"
			) {
				setProfile(null);
			} else {
				setError(
					cause instanceof Error ? cause.message : "Could not load profile.",
				);
			}
		} finally {
			setLoading(false);
		}
	}, []);

	useEffect(() => {
		void loadProfile();
	}, [loadProfile]);

	if (loading) {
		return <main className="loading">Loading Twiggy Genie…</main>;
	}

	return profile ? (
		<GenieApp profile={profile} onProfileChange={loadProfile} />
	) : (
		<AuthScreen onAuthenticated={loadProfile} error={error} />
	);
}

function AuthScreen({
	onAuthenticated,
	error: initialError,
}: {
	onAuthenticated: () => Promise<void>;
	error: string | null;
}) {
	const [mode, setMode] = useState<"login" | "signup">("login");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState(initialError);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setBusy(true);
		setNotice(null);
		const form = new FormData(event.currentTarget);
		const email = String(form.get("email") ?? "");
		const password = String(form.get("password") ?? "");
		try {
			if (mode === "login") {
				await request("/api/auth/login", {
					method: "POST",
					body: JSON.stringify({ email, password }),
				});
			} else {
				await request("/api/auth/signup", {
					method: "POST",
					body: JSON.stringify({
						email,
						password,
						name: String(form.get("name") ?? "").trim() || undefined,
						address: String(form.get("address") ?? "").trim() || undefined,
						city: String(form.get("city") ?? "").trim(),
						diet: String(form.get("diet") ?? "veg"),
						allergens: splitAllergens(String(form.get("allergens") ?? "")),
						budget_inr: Number(form.get("budget_inr")),
					}),
				});
			}
			await onAuthenticated();
		} catch (cause) {
			setNotice(cause instanceof Error ? cause.message : "Sign-in failed.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<main className="auth-page">
			<section className="auth-card">
				<Brand />
				<p className="eyebrow">YOUR FOOD, YOUR RULES</p>
				<h1>{mode === "login" ? "Welcome back" : "Create your account"}</h1>
				<p className="muted">
					Build a safe order with your preferences, then review it before
					anything is placed.
				</p>
				{notice && <div className="notice error">{notice}</div>}
				<form className="form-grid" onSubmit={submit}>
					{mode === "signup" && (
						<>
							<label>
								Name
								<input name="name" autoComplete="name" />
							</label>
							<label>
								Delivery address
								<input name="address" autoComplete="street-address" />
							</label>
							<div className="form-row">
								<label>
									City
									<input name="city" required autoComplete="address-level2" />
								</label>
								<label>
									Diet
									<select name="diet" defaultValue="veg">
										<option value="veg">Vegetarian</option>
										<option value="jain">Jain</option>
										<option value="eggetarian">Eggetarian</option>
										<option value="nonveg">Non-vegetarian</option>
									</select>
								</label>
							</div>
							<label>
								Allergens to avoid
								<input name="allergens" placeholder="e.g. peanuts, sesame" />
							</label>
							<label>
								Budget (₹)
								<input
									name="budget_inr"
									type="number"
									min="1"
									defaultValue="500"
									required
								/>
							</label>
						</>
					)}
					<label>
						Email
						<input name="email" type="email" autoComplete="email" required />
					</label>
					<label>
						Password
						<input
							name="password"
							type="password"
							autoComplete={
								mode === "login" ? "current-password" : "new-password"
							}
							minLength={8}
							required
						/>
					</label>
					<button className="primary full-width" type="submit" disabled={busy}>
						{busy
							? "One moment…"
							: mode === "login"
								? "Sign in"
								: "Create account"}
					</button>
				</form>
				<button
					className="text-button"
					type="button"
					onClick={() => {
						setMode(mode === "login" ? "signup" : "login");
						setNotice(null);
					}}
				>
					{mode === "login"
						? "New here? Create an account"
						: "Already have an account? Sign in"}
				</button>
			</section>
		</main>
	);
}

function GenieApp({
	profile,
	onProfileChange,
}: {
	profile: Profile;
	onProfileChange: () => Promise<void>;
}) {
	const [profileOpen, setProfileOpen] = useState(false);
	const [notice, setNotice] = useState<Notice | null>(null);
	const [chat, setChat] = useState<ChatRecord | null>(null);
	const [cart, setCart] = useState<Cart>(emptyCart);
	const [order, setOrder] = useState<Record<string, unknown> | null>(null);
	const [liveOrder, setLiveOrder] = useState<Record<string, unknown> | null>(
		null,
	);
	const reportError = useCallback(
		(text: string) => setNotice({ kind: "error", text }),
		[],
	);
	const handleOrderConfirmed = useCallback((value: Record<string, unknown>) => {
		setOrder(value);
		setLiveOrder(value);
		setChat((current) =>
			current ? { ...current, pending_confirmation: false } : current,
		);
	}, []);
	const handleNewRequest = useCallback(() => setOrder(null), []);
	const handleOrderStatusUpdate = useCallback(
		(value: Record<string, unknown>) => {
			setLiveOrder(value);
			setOrder((current) =>
				current?.order_id === value.order_id ? value : current,
			);
		},
		[],
	);

	const refreshCart = useCallback(async () => {
		try {
			setCart(await request<Cart>("/api/cart"));
		} catch {
			setNotice({ kind: "error", text: "The cart could not be refreshed." });
		}
	}, []);

	const loadChat = useCallback(async () => {
		try {
			const current = await request<ChatRecord>("/api/chats");
			if (current.id) {
				setChat(current);
			} else {
				setChat(await request<ChatRecord>("/api/chats", { method: "POST" }));
			}
		} catch (cause) {
			setNotice({
				kind: "error",
				text: cause instanceof Error ? cause.message : "Could not load chat.",
			});
		}
	}, []);

	useEffect(() => {
		void Promise.all([loadChat(), refreshCart()]);
	}, [loadChat, refreshCart]);

	useEffect(() => {
		let active = true;
		const loadLatestOrder = async () => {
			try {
				const orders =
					await request<Array<Record<string, unknown>>>("/api/orders");
				const orderId = orders[0]?.order_id;
				if (typeof orderId !== "string") return;
				const latest = await request<Record<string, unknown>>(
					`/api/orders/${orderId}`,
				);
				if (active) setLiveOrder(latest);
			} catch (cause) {
				if (active) {
					reportError(
						cause instanceof Error
							? `Order status could not be loaded: ${cause.message}`
							: "Order status could not be loaded.",
					);
				}
			}
		};
		void loadLatestOrder();
		return () => {
			active = false;
		};
	}, [reportError]);

	useEffect(() => {
		const orderId =
			typeof liveOrder?.order_id === "string" ? liveOrder.order_id : null;
		const orderStatus =
			typeof liveOrder?.status === "string" ? liveOrder.status : null;
		if (
			!orderId ||
			orderStatus === "DELIVERED" ||
			orderStatus === "CANCELLED"
		) {
			return;
		}

		let active = true;
		const refreshOrderStatus = async () => {
			try {
				const updated = await request<Record<string, unknown>>(
					`/api/orders/${orderId}`,
				);
				if (active) handleOrderStatusUpdate(updated);
			} catch (cause) {
				if (active) {
					reportError(
						cause instanceof Error
							? `Order status could not be refreshed: ${cause.message}`
							: "Order status could not be refreshed.",
					);
				}
			}
		};
		const interval = window.setInterval(() => {
			void refreshOrderStatus();
		}, 10_000);
		return () => {
			active = false;
			window.clearInterval(interval);
		};
	}, [
		liveOrder?.order_id,
		liveOrder?.status,
		handleOrderStatusUpdate,
		reportError,
	]);

	async function logout() {
		await request("/api/auth/logout", { method: "POST" });
		window.location.reload();
	}

	async function confirmOrder() {
		if (!chat?.id) return;
		try {
			const placed = await request<Record<string, unknown>>(
				`/api/chats/${chat.id}/confirm`,
				{ method: "POST", body: "{}" },
			);
			setOrder(placed);
			setChat((current) =>
				current ? { ...current, pending_confirmation: false } : current,
			);
			setNotice({ kind: "success", text: "Your order is confirmed." });
			await refreshCart();
		} catch (cause) {
			setNotice({
				kind: "error",
				text:
					cause instanceof Error ? cause.message : "Order confirmation failed.",
			});
			await loadChat();
		}
	}

	return (
		<main className="app-shell">
			<header className="topbar">
				<Brand />
				<div className="topbar-actions">
					<button
						className="secondary"
						type="button"
						onClick={() => setProfileOpen(!profileOpen)}
					>
						Profile
					</button>
					<button className="text-button" type="button" onClick={logout}>
						Sign out
					</button>
				</div>
			</header>
			{notice && (
				<output className={`notice ${notice.kind}`}>
					{notice.text}
					<button
						type="button"
						aria-label="Dismiss"
						onClick={() => setNotice(null)}
					>
						×
					</button>
				</output>
			)}
			{profileOpen && (
				<ProfileEditor
					profile={profile}
					onSaved={async () => {
						await onProfileChange();
						setProfileOpen(false);
						setNotice({ kind: "success", text: "Profile saved." });
					}}
				/>
			)}
			<section className="welcome">
				<div>
					<p className="eyebrow">THE GENIE IS READY</p>
					<h1>What sounds good?</h1>
					<p className="muted">
						Your saved diet, allergens and budget are checked by the server.
					</p>
				</div>
				<div className="profile-summary">
					<span className="summary-label">TODAY'S GUARDRAILS</span>
					<strong>{profile.diet}</strong>
					<span>
						{profile.allergens.length
							? `Avoiding ${profile.allergens.join(", ")}`
							: "No saved allergens"}
					</span>
					<span>Budget {money(profile.budget_inr)}</span>
				</div>
			</section>
			{chat ? (
				<div className="workspace">
					<ChatPanel
						chat={chat}
						cart={cart}
						liveOrder={liveOrder}
						onChatUpdate={setChat}
						onCartChange={refreshCart}
						onError={reportError}
						onOrderConfirmed={handleOrderConfirmed}
						onNewRequest={handleNewRequest}
						order={order}
						onConfirm={confirmOrder}
					/>
					<aside className="order-sidebar">
						<CartPanel cart={cart} />
						<LiveOrderPanel order={liveOrder} />
					</aside>
				</div>
			) : (
				<div className="loading">Opening your chat…</div>
			)}
		</main>
	);
}

function ChatPanel({
	chat,
	cart,
	liveOrder,
	onChatUpdate,
	onCartChange,
	onError,
	onOrderConfirmed,
	onNewRequest,
	order,
	onConfirm,
}: {
	chat: ChatRecord;
	cart: Cart;
	liveOrder: Record<string, unknown> | null;
	onChatUpdate: (chat: ChatRecord) => void;
	onCartChange: () => Promise<void>;
	onError: (message: string) => void;
	onOrderConfirmed: (order: Record<string, unknown>) => void;
	onNewRequest: () => void;
	order: Record<string, unknown> | null;
	onConfirm: () => Promise<void>;
}) {
	const [input, setInput] = useState("");
	const [showNewMessages, setShowNewMessages] = useState(false);
	const [mobileDetailsOpen, setMobileDetailsOpen] = useState(false);
	const [isListening, setIsListening] = useState(false);
	const [speakerEnabled, setSpeakerEnabled] = useState(false);
	const [unclearVoiceApproval, setUnclearVoiceApproval] = useState(false);
	const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
	const conversationRef = useRef<HTMLDivElement>(null);
	const autoScroll = useRef(true);
	const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
	const receivedVoiceResult = useRef(false);
	const recognitionFailed = useRef(false);
	const speakerEnabledRef = useRef(speakerEnabled);
	speakerEnabledRef.current = speakerEnabled;
	const refreshChat = useCallback(async () => {
		try {
			const updated = await request<ChatRecord>("/api/chats");
			onChatUpdate(updated);
		} catch {
			onError("Chat status could not be refreshed.");
		}
	}, [onChatUpdate, onError]);

	const transport = useMemo(
		() =>
			new DefaultChatTransport({
				api: "/api/chat",
				prepareSendMessagesRequest: ({ id, messages }) => {
					const latest = messages.at(-1);
					const message = latest?.parts
						.filter((part) => part.type === "text")
						.map((part) => (part.type === "text" ? part.text : ""))
						.join("");
					return { body: { chat_id: id, message } };
				},
			}),
		[],
	);
	const { messages, sendMessage, status, stop } = useChat({
		...(chat.id ? { id: chat.id } : {}),
		messages: chat.messages,
		transport,
		onFinish: ({ messages: finishedMessages }) => {
			const placedOrder = getLatestPlacedOrder(finishedMessages);
			if (placedOrder) onOrderConfirmed(placedOrder);
			const latestAssistant = finishedMessages.at(-1);
			if (speakerEnabledRef.current && latestAssistant?.role === "assistant") {
				const reply = latestAssistant.parts
					.filter((part) => part.type === "text")
					.map((part) => (part.type === "text" ? part.text : ""))
					.join("\n")
					.trim();
				if (
					reply &&
					typeof window !== "undefined" &&
					"speechSynthesis" in window &&
					typeof SpeechSynthesisUtterance !== "undefined"
				) {
					const utterance = new SpeechSynthesisUtterance(reply);
					utterance.lang = "en-IN";
					window.speechSynthesis.cancel();
					window.speechSynthesis.speak(utterance);
				}
			}
			const lastMessage = finishedMessages.at(-1);
			if (
				lastMessage?.role === "assistant" &&
				!lastMessage.parts.some(
					(part) => part.type === "text" && part.text.trim().length > 0,
				)
			) {
				onError(
					"Genie finished without a reply. Your cart is refreshed; please try again.",
				);
			}
			void refreshChat();
			void onCartChange();
		},
		onError: () =>
			onError("Genie is having trouble right now. Please try again."),
	});
	const previousToolSignature = useRef("");

	useEffect(() => {
		const signature = messages
			.flatMap((message) => message.parts)
			.map((part) => {
				const tool = toolInfo(part);
				return tool ? `${tool.name}:${tool.state}` : "";
			})
			.filter(Boolean)
			.join("|");
		if (signature !== previousToolSignature.current) {
			previousToolSignature.current = signature;
			void onCartChange();
		}
	}, [messages, onCartChange]);

	const preview = getLatestPreview(messages);
	const displayedOrder = order ?? getLatestPlacedOrder(messages);
	const [confirming, setConfirming] = useState(false);

	useEffect(() => {
		if (messages.length === 0) return;
		if (autoScroll.current) {
			const conversation = conversationRef.current;
			conversation?.scrollTo({
				top: conversation.scrollHeight,
				behavior: "auto",
			});
			setShowNewMessages(false);
		} else {
			setShowNewMessages(true);
		}
	}, [messages]);

	useEffect(
		() => () => {
			recognitionRef.current?.abort();
			window.speechSynthesis?.cancel();
		},
		[],
	);

	function sendPrompt(text: string) {
		if (status !== "ready") return;
		window.speechSynthesis?.cancel();
		setUnclearVoiceApproval(false);
		setVoiceNotice(null);
		setInput("");
		onNewRequest();
		void sendMessage({ text });
	}

	function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const text = input.trim();
		if (!text || status !== "ready" || isListening || unclearVoiceApproval) {
			return;
		}
		sendPrompt(text);
	}

	function toggleVoiceInput() {
		if (isListening) {
			recognitionRef.current?.stop();
			return;
		}

		window.speechSynthesis?.cancel();
		const speechWindow = window as SpeechRecognitionWindow;
		const SpeechRecognition =
			speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
		if (!SpeechRecognition) {
			setVoiceNotice("Voice input isn't supported here. You can type instead.");
			return;
		}

		let recognition: SpeechRecognitionLike;
		try {
			recognition = new SpeechRecognition();
		} catch {
			setVoiceNotice("Voice input couldn't start. You can type instead.");
			return;
		}

		receivedVoiceResult.current = false;
		recognitionFailed.current = false;
		recognition.lang = "en-IN";
		recognition.continuous = false;
		recognition.interimResults = false;
		recognition.maxAlternatives = 1;
		recognition.onstart = () => {
			setIsListening(true);
			setVoiceNotice("Listening…");
		};
		recognition.onresult = (event) => {
			const finalResults: SpeechRecognitionResultLike[] = [];
			for (let index = 0; index < event.results.length; index += 1) {
				const result = event.results[index];
				if (result?.isFinal) finalResults.push(result);
			}
			const alternatives = finalResults
				.map((result) => result[0])
				.filter(
					(alternative): alternative is SpeechRecognitionAlternativeLike =>
						alternative !== undefined,
				);
			const transcript = alternatives
				.map((alternative) => alternative.transcript)
				.join(" ")
				.replace(/\s+/g, " ")
				.trim();
			if (!transcript) return;

			receivedVoiceResult.current = true;
			const confidences = alternatives
				.map((alternative) => alternative.confidence)
				.filter(
					(confidence): confidence is number =>
						typeof confidence === "number" && Number.isFinite(confidence),
				);
			const confidence =
				confidences.length === alternatives.length
					? Math.min(...confidences)
					: null;
			const needsReview =
				isApprovalPhrase(transcript) &&
				(confidence === null || confidence < 0.8);
			setInput(transcript);
			setUnclearVoiceApproval(needsReview);
			setVoiceNotice(
				needsReview
					? "Approval audio was unclear. Type it yourself before sending."
					: "Transcript ready to review before sending.",
			);
		};
		recognition.onerror = (event) => {
			recognitionFailed.current = true;
			setIsListening(false);
			setVoiceNotice(
				event.error === "not-allowed" || event.error === "service-not-allowed"
					? "Microphone permission denied. You can still type."
					: event.error === "no-speech"
						? "No speech heard. You can type instead."
						: "Voice input failed. You can type instead.",
			);
		};
		recognition.onend = () => {
			setIsListening(false);
			if (!receivedVoiceResult.current && !recognitionFailed.current) {
				setVoiceNotice("No speech heard. You can type instead.");
			}
			if (recognitionRef.current === recognition) {
				recognitionRef.current = null;
			}
		};
		recognitionRef.current = recognition;
		try {
			recognition.start();
		} catch (cause) {
			recognitionRef.current = null;
			setIsListening(false);
			setVoiceNotice(
				cause instanceof DOMException && cause.name === "NotAllowedError"
					? "Microphone permission denied. You can still type."
					: "Voice input couldn't start. You can type instead.",
			);
		}
	}

	function toggleSpeaker() {
		if (
			!("speechSynthesis" in window) ||
			typeof SpeechSynthesisUtterance === "undefined"
		) {
			setVoiceNotice("Read aloud isn't supported here. You can still chat.");
			return;
		}
		if (speakerEnabled) window.speechSynthesis.cancel();
		setSpeakerEnabled(!speakerEnabled);
		setVoiceNotice(null);
	}

	return (
		<section className="chat-panel panel">
			<div className="panel-heading">
				<div>
					<p className="eyebrow">GENIE CHAT</p>
					<h2>Build your order</h2>
				</div>
				{status !== "ready" && (
					<button className="text-button" type="button" onClick={stop}>
						Stop
					</button>
				)}
			</div>
			<div
				className="conversation"
				aria-live="polite"
				ref={conversationRef}
				onScroll={(event) => {
					const conversation = event.currentTarget;
					const nearBottom =
						conversation.scrollHeight -
							conversation.scrollTop -
							conversation.clientHeight <
						72;
					autoScroll.current = nearBottom;
					if (nearBottom) setShowNewMessages(false);
				}}
			>
				{messages.length === 0 && (
					<div className="empty-chat">
						<div className="sparkle">✦</div>
						<strong>Tell me what you're craving.</strong>
						<span>
							Try a quick question below or tell me what you're craving.
						</span>
					</div>
				)}
				{messages.map((message) => (
					<article
						className={`message ${message.role === "user" ? "user-message" : "assistant-message"}`}
						key={message.id}
					>
						<div className="message-label">
							{message.role === "user" ? "You" : "Genie"}
						</div>
						{message.parts.map((part, index) => {
							if (part.type === "text") {
								return (
									<p
										className="message-text"
										key={`${message.id}-text-${index}`}
									>
										{renderMessageText(part.text)}
									</p>
								);
							}
							const info = toolInfo(part);
							return info ? (
								<ToolTrace info={info} key={`${message.id}-tool-${index}`} />
							) : null;
						})}
					</article>
				))}
				{status === "submitted" && (
					<output className="typing-indicator">
						<span />
						<span />
						<span />
						Genie is checking the menu…
					</output>
				)}
				{showNewMessages && (
					<button
						className="new-messages-button"
						type="button"
						onClick={() => {
							autoScroll.current = true;
							setShowNewMessages(false);
							conversationRef.current?.scrollTo({
								top: conversationRef.current.scrollHeight,
								behavior: "smooth",
							});
						}}
					>
						New messages
					</button>
				)}
			</div>
			{status === "ready" &&
				preview &&
				chat.pending_confirmation &&
				!displayedOrder && (
					<section className="preview-card" aria-label="Order preview">
						<div className="preview-title">
							<strong className="preview-restaurant">
								{preview.restaurantName || "Your order"}
							</strong>
							<strong className="preview-total">{money(preview.total)}</strong>
						</div>
						<ul>
							{preview.items.map((item, index) => (
								<li key={`${item.name}-${index}`}>
									<span>
										{item.quantity} × {item.name}
									</span>
									<span>{money(item.total)}</span>
								</li>
							))}
						</ul>
						<div className="preview-actions">
							<button
								className="primary"
								type="button"
								disabled={confirming}
								onClick={async () => {
									setConfirming(true);
									try {
										await onConfirm();
									} finally {
										setConfirming(false);
									}
								}}
							>
								{confirming ? "Placing order…" : "Confirm and place order"}
							</button>
							<p className="fine-print">Nothing is placed until you confirm.</p>
						</div>
					</section>
				)}
			{displayedOrder && (
				<div className="order-success">
					<strong>Order placed</strong>
					<span>
						{typeof displayedOrder.order_id === "string"
							? `Order ${displayedOrder.order_id}`
							: "Your order is confirmed."}
					</span>
				</div>
			)}
			<div className="chat-controls">
				<button
					className="mobile-order-bar"
					type="button"
					onClick={() => setMobileDetailsOpen(true)}
				>
					<span>
						<strong>Cart · {cart.items.length}</strong>
						<span>{money(cart.total_inr)}</span>
					</span>
					<strong>
						{typeof liveOrder?.status === "string"
							? `Order ${liveOrder.status}`
							: "View order details"}
					</strong>
				</button>
				<div className="quick-questions">
					{quickQuestions.map((question) => (
						<button
							className="quick-question"
							key={question}
							type="button"
							disabled={status !== "ready"}
							onClick={() => sendPrompt(question)}
						>
							{question}
						</button>
					))}
				</div>
				<form className="composer" onSubmit={submit}>
					<input
						value={input}
						onChange={(event) => {
							const value = event.target.value;
							setInput(value);
							if (unclearVoiceApproval && !isApprovalPhrase(value)) {
								setUnclearVoiceApproval(false);
								setVoiceNotice("Transcript edited. Review it before sending.");
							}
						}}
						placeholder="Ask for a dish, cuisine or change…"
						aria-label="Message Genie"
						disabled={status !== "ready"}
						maxLength={2000}
					/>
					<button
						className="secondary voice-control"
						type="button"
						aria-label={isListening ? "Stop voice input" : "Start voice input"}
						title={isListening ? "Stop voice input" : "Start voice input"}
						disabled={status !== "ready"}
						onClick={toggleVoiceInput}
					>
						{isListening ? "■" : "🎙"}
					</button>
					<button
						className={`secondary voice-control speaker-toggle${speakerEnabled ? " is-active" : ""}`}
						type="button"
						aria-label={
							speakerEnabled ? "Turn off read aloud" : "Turn on read aloud"
						}
						aria-pressed={speakerEnabled}
						title={
							speakerEnabled ? "Turn off read aloud" : "Turn on read aloud"
						}
						onClick={toggleSpeaker}
					>
						{speakerEnabled ? "🔊" : "🔈"}
					</button>
					<button
						className="primary send-button"
						type="submit"
						disabled={
							status !== "ready" ||
							isListening ||
							unclearVoiceApproval ||
							!input.trim()
						}
					>
						Send
					</button>
				</form>
				{voiceNotice && (
					<output className="voice-notice" aria-live="polite">
						{voiceNotice}
					</output>
				)}
			</div>
			{mobileDetailsOpen && (
				<div className="mobile-details-backdrop">
					<section
						className="mobile-details"
						role="dialog"
						aria-modal="true"
						aria-label="Cart and live order details"
					>
						<div className="mobile-details-heading">
							<h2>Order details</h2>
							<button
								className="text-button"
								type="button"
								onClick={() => setMobileDetailsOpen(false)}
								aria-label="Close order details"
							>
								Close
							</button>
						</div>
						<CartPanel cart={cart} />
						<LiveOrderPanel order={liveOrder} />
					</section>
				</div>
			)}
		</section>
	);
}

function renderMessageText(text: string): ReactNode[] {
	const emphasisOccurrences = new Map<string, number>();
	return text.split(/(\*\*[^*]+\*\*)/g).map((part) => {
		if (part.startsWith("**") && part.endsWith("**")) {
			const occurrence = emphasisOccurrences.get(part) ?? 0;
			emphasisOccurrences.set(part, occurrence + 1);
			return <strong key={`${part}-${occurrence}`}>{part.slice(2, -2)}</strong>;
		}
		return part;
	});
}

type ToolInfo = {
	name: string;
	state: string;
	input: unknown;
	output: unknown;
};

function toolInfo(part: UIMessage["parts"][number]): ToolInfo | null {
	if (!part.type.startsWith("tool-") && part.type !== "dynamic-tool") {
		return null;
	}
	if (!("state" in part)) return null;
	const name =
		"toolName" in part && typeof part.toolName === "string"
			? part.toolName
			: part.type.slice("tool-".length);
	return {
		name,
		state: String(part.state),
		input: "input" in part ? part.input : undefined,
		output: "output" in part ? part.output : undefined,
	};
}

function ToolTrace({ info }: { info: ToolInfo }) {
	const label = info.name.replaceAll("_", " ");
	const detail =
		info.state === "output-available"
			? info.output
			: (info.input ?? "Waiting for tool input");
	return (
		<details className="tool-trace">
			<summary>
				<span className="tool-mark">↗</span>
				<span>{label}</span>
				<span className="tool-state">{info.state.replaceAll("-", " ")}</span>
			</summary>
			<pre>{JSON.stringify(detail, null, 2)}</pre>
		</details>
	);
}

type PreviewItem = { name: string; quantity: number; total: number };
type Preview = {
	total: number;
	restaurantName: string | null;
	items: PreviewItem[];
};

function getLatestPreview(messages: UIMessage[]): Preview | null {
	for (const message of [...messages].reverse()) {
		for (const part of [...message.parts].reverse()) {
			const info = toolInfo(part);
			if (
				!info ||
				!info.name.endsWith("preview_order") ||
				info.state !== "output-available" ||
				!isRecord(info.output) ||
				info.output.status !== "ready" ||
				!isRecord(info.output.cart)
			) {
				continue;
			}
			const cart = info.output.cart;
			const items = Array.isArray(cart.items)
				? cart.items.flatMap((item) => {
						if (
							!isRecord(item) ||
							typeof item.name !== "string" ||
							typeof item.quantity !== "number" ||
							typeof item.line_total_inr !== "number"
						) {
							return [];
						}
						return [
							{
								name: item.name,
								quantity: item.quantity,
								total: item.line_total_inr,
							},
						];
					})
				: [];
			if (typeof cart.total_inr !== "number") return null;
			return {
				total: cart.total_inr,
				restaurantName:
					isRecord(cart.restaurant) && typeof cart.restaurant.name === "string"
						? cart.restaurant.name
						: null,
				items,
			};
		}
	}
	return null;
}

function getLatestPlacedOrder(
	messages: UIMessage[],
): Record<string, unknown> | null {
	if (messages.at(-1)?.role !== "assistant") return null;
	for (const message of [...messages].reverse()) {
		for (const part of [...message.parts].reverse()) {
			const info = toolInfo(part);
			if (
				info?.name.endsWith("place_order") &&
				info.state === "output-available" &&
				isRecord(info.output) &&
				info.output.status === "PLACED" &&
				typeof info.output.order_id === "string"
			) {
				return info.output;
			}
		}
	}
	return null;
}

function CartPanel({ cart }: { cart: Cart }) {
	return (
		<aside className="cart-panel panel">
			<div className="panel-heading">
				<div>
					<p className="eyebrow">LIVE CART</p>
					<h2>Your order</h2>
				</div>
				<span className="cart-count">{cart.items.length}</span>
			</div>
			{cart.restaurant ? (
				<>
					<div className="restaurant-line">
						<strong>{cart.restaurant.name}</strong>
						<span className={cart.restaurant.is_open ? "open" : "closed"}>
							{cart.restaurant.is_open ? "Open" : "Closed"}
						</span>
					</div>
					<div className="cart-items">
						{cart.items.map((item) => (
							<div className="cart-item" key={item.dish_id}>
								<div>
									<strong>{item.name}</strong>
									<span>
										{item.quantity} × {money(item.unit_price_inr)}
									</span>
								</div>
								<strong>{money(item.line_total_inr)}</strong>
							</div>
						))}
					</div>
					<div className="cart-total">
						<span>Total</span>
						<strong>{money(cart.total_inr)}</strong>
					</div>
					<div className="cart-foot">
						<span>Budget {money(cart.budget_cap_inr)}</span>
						{cart.eta_min !== null && <span>About {cart.eta_min} min</span>}
					</div>
				</>
			) : (
				<div className="cart-empty">
					<div className="plate-icon">◌</div>
					<strong>Your cart is waiting</strong>
					<span>Genie will add dishes here as you decide.</span>
				</div>
			)}
		</aside>
	);
}

function LiveOrderPanel({ order }: { order: Record<string, unknown> | null }) {
	return (
		<section className="live-order-panel panel">
			<p className="eyebrow">LIVE ORDER</p>
			<strong className="live-order-status">
				{typeof order?.status === "string" ? order.status : "No active order"}
			</strong>
			{typeof order?.order_id === "string" && (
				<span className="live-order-id">Order {order.order_id}</span>
			)}
			{typeof order?.eta_at === "string" && (
				<span className="live-order-eta">
					ETA{" "}
					{new Date(order.eta_at).toLocaleTimeString([], {
						hour: "numeric",
						minute: "2-digit",
					})}
				</span>
			)}
		</section>
	);
}

function ProfileEditor({
	profile,
	onSaved,
}: {
	profile: Profile;
	onSaved: () => Promise<void>;
}) {
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function submit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSaving(true);
		setError(null);
		const form = new FormData(event.currentTarget);
		try {
			await request("/api/profile", {
				method: "PUT",
				body: JSON.stringify({
					name: String(form.get("name") ?? "").trim() || undefined,
					address: String(form.get("address") ?? "").trim() || undefined,
					city: String(form.get("city") ?? "").trim(),
					diet: String(form.get("diet") ?? "veg"),
					allergens: splitAllergens(String(form.get("allergens") ?? "")),
					budget_inr: Number(form.get("budget_inr")),
				}),
			});
			await onSaved();
		} catch (cause) {
			setError(
				cause instanceof Error ? cause.message : "Could not save profile.",
			);
		} finally {
			setSaving(false);
		}
	}

	return (
		<form className="profile-editor panel" onSubmit={submit}>
			<div className="panel-heading">
				<div>
					<p className="eyebrow">YOUR PREFERENCES</p>
					<h2>Profile</h2>
				</div>
			</div>
			{error && <div className="notice error">{error}</div>}
			<div className="profile-fields">
				<label>
					Name
					<input name="name" defaultValue={profile.name ?? ""} />
				</label>
				<label>
					Address
					<input name="address" defaultValue={profile.address ?? ""} />
				</label>
				<label>
					City
					<input name="city" defaultValue={profile.city} required />
				</label>
				<label>
					Diet
					<select name="diet" defaultValue={profile.diet}>
						<option value="veg">Vegetarian</option>
						<option value="jain">Jain</option>
						<option value="eggetarian">Eggetarian</option>
						<option value="nonveg">Non-vegetarian</option>
					</select>
				</label>
				<label>
					Allergens
					<input name="allergens" defaultValue={profile.allergens.join(", ")} />
				</label>
				<label>
					Budget (₹)
					<input
						name="budget_inr"
						type="number"
						min="1"
						defaultValue={profile.budget_inr}
						required
					/>
				</label>
			</div>
			<button className="primary" type="submit" disabled={saving}>
				{saving ? "Saving…" : "Save profile"}
			</button>
		</form>
	);
}

function splitAllergens(value: string): string[] {
	return [
		...new Set(
			value
				.split(",")
				.map((allergen) => allergen.trim().toLowerCase())
				.filter(Boolean),
		),
	];
}

function Brand() {
	return (
		<div className="brand">
			<span className="brand-mark">t</span>
			<span>
				Twiggy <strong>Genie</strong>
			</span>
		</div>
	);
}

export default App;
