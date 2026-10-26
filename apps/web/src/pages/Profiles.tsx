import React, { useEffect, useState } from "react";
import { trpc } from "../trpc";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
	Sliders,
	ThumbsUp,
	ThumbsDown,
	RotateCcw,
	Plus,
	Trash2,
	CheckCircle2,
	Bookmark,
	Clock,
	Play,
	AlertCircle,
	AlertTriangle,
} from "lucide-react";

function arrayToString(val: string | string[] | null | undefined): string {
	if (!val) return "";
	if (Array.isArray(val)) return val.join(", ");
	try {
		const parsed = JSON.parse(val);
		if (Array.isArray(parsed)) return parsed.join(", ");
	} catch {
		// return as-is if not valid JSON
	}
	return val;
}

function stringToArray(val: string): string[] {
	return val
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

export const Profiles: React.FC = () => {
	const utils = trpc.useUtils();
	const profilesListQuery = trpc.profiles.listProfiles.useQuery();

	const [activeProfileId, setActiveProfileId] = useState<number | undefined>(undefined);

	useEffect(() => {
		if (
			profilesListQuery.data &&
			profilesListQuery.data.length > 0 &&
			activeProfileId === undefined
		) {
			setActiveProfileId(profilesListQuery.data[0].id);
		}
	}, [profilesListQuery.data, activeProfileId]);

	const activeProfile =
		profilesListQuery.data?.find((p) => p.id === activeProfileId) || profilesListQuery.data?.[0];

	const profileQuery = trpc.profiles.getProfile.useQuery(
		{ id: activeProfileId },
		{ enabled: !!activeProfileId },
	);

	const feedbackQuery = trpc.feedback.getFeedbackStats.useQuery();

	const createProfileMutation = trpc.profiles.createProfile.useMutation({
		onSuccess: (newProfile) => {
			utils.profiles.listProfiles.invalidate();
			setActiveProfileId(newProfile.id);
			setShowNewProfileModal(false);
			setNewProfileName("");
			setSaveSuccess("New category profile created successfully!");
			setTimeout(() => setSaveSuccess(""), 3000);
		},
	});

	const updateProfileMutation = trpc.profiles.updateProfile.useMutation({
		onSuccess: () => {
			utils.profiles.listProfiles.invalidate();
			utils.profiles.getProfile.invalidate();
			setSaveSuccess("Interest profile saved successfully!");
			setTimeout(() => setSaveSuccess(""), 3000);
		},
	});

	const deleteProfileMutation = trpc.profiles.deleteProfile.useMutation({
		onSuccess: () => {
			utils.profiles.listProfiles.invalidate();
			setActiveProfileId(undefined);
			setSaveSuccess("Category profile deleted.");
			setTimeout(() => setSaveSuccess(""), 3000);
		},
	});

	const voteSourceMutation = trpc.feedback.voteSource.useMutation({
		onSuccess: () => {
			utils.feedback.getFeedbackStats.invalidate();
		},
	});

	const voteClusterMutation = trpc.feedback.voteCluster.useMutation({
		onSuccess: () => {
			utils.feedback.getFeedbackStats.invalidate();
		},
	});

	const [name, setName] = useState("General News");
	const [keywords, setKeywords] = useState("");
	const [topics, setTopics] = useState("");
	const [entities, setEntities] = useState("");
	const [includeRules, setIncludeRules] = useState("");
	const [excludeRules, setExcludeRules] = useState("");
	const [similarityThreshold, setSimilarityThreshold] = useState(0.65);
	const [maxClusterCap, setMaxClusterCap] = useState(10);
	const [minClusterCount, setMinClusterCount] = useState(1);
	const [scheduleEnabled, setScheduleEnabled] = useState<boolean>(false);
	const [scheduleCron, setScheduleCron] = useState<string>("0 9 * * *");
	const [scheduleTimezone, setScheduleTimezone] = useState<string>("America/Los_Angeles");
	const [ntfyTopic, setNtfyTopic] = useState("");
	const [pushoverUserKey, setPushoverUserKey] = useState("");
	const [pushoverAppToken, setPushoverAppToken] = useState("");

	const [saveSuccess, setSaveSuccess] = useState("");
	const [generateFeedback, setGenerateFeedback] = useState<{
		type: "success" | "skipped" | "error";
		message: string;
	} | null>(null);
	const [showNewProfileModal, setShowNewProfileModal] = useState(false);
	const [newProfileName, setNewProfileName] = useState("");

	const startProfileRunMutation = trpc.runs.startProfileRun.useMutation({
		onSuccess: (data) => {
			utils.runs.listRuns.invalidate();
			setGenerateFeedback(
				data.started
					? { type: "success", message: `Digest run #${data.runId} started.` }
					: {
							type: "skipped",
							message: `Digest generation skipped: ${data.reason.replaceAll("_", " ")}.`,
						},
			);
			setTimeout(() => setGenerateFeedback(null), 6000);
		},
		onError: (error) => {
			setGenerateFeedback({
				type: "error",
				message: error?.message || "Failed to trigger profile digest generation.",
			});
			setTimeout(() => setGenerateFeedback(null), 6000);
		},
	});

	const handleGenerateNow = () => {
		if (!activeProfileId) return;
		setGenerateFeedback(null);
		startProfileRunMutation.mutate({ profileId: activeProfileId });
	};

	useEffect(() => {
		const p = profileQuery.data || activeProfile;
		if (p) {
			setName(p.name || "General News");
			setKeywords(arrayToString(p.keywords));
			setTopics(arrayToString(p.topics));
			setEntities(arrayToString(p.entities));
			setIncludeRules(arrayToString(p.include_rules));
			setExcludeRules(arrayToString(p.exclude_rules));
			setSimilarityThreshold(p.similarity_threshold ?? 0.65);
			setMaxClusterCap(p.max_cluster_cap ?? 10);
			setMinClusterCount(p.min_cluster_count ?? 1);
			setScheduleEnabled(p.schedule_enabled === 1);
			setScheduleCron(p.schedule_cron || "0 9 * * *");
			setScheduleTimezone(p.schedule_timezone || "America/Los_Angeles");
			setNtfyTopic(p.ntfy_topic || "");
			setPushoverUserKey(p.pushover_user_key || "");
			setPushoverAppToken(p.pushover_app_token || "");
		}
	}, [profileQuery.data, activeProfile]);

	const handleSubmit = (e: React.FormEvent) => {
		e.preventDefault();
		setSaveSuccess("");

		updateProfileMutation.mutate({
			id: activeProfileId,
			name: name.trim() || "General News",
			keywords: stringToArray(keywords),
			topics: stringToArray(topics),
			entities: stringToArray(entities),
			include_rules: stringToArray(includeRules),
			exclude_rules: stringToArray(excludeRules),
			similarity_threshold: Number(similarityThreshold),
			max_cluster_cap: Number(maxClusterCap),
			min_cluster_count: Number(minClusterCount),
			schedule_enabled: scheduleEnabled,
			schedule_cron: scheduleCron.trim() || "0 9 * * *",
			schedule_timezone: scheduleTimezone.trim() || "America/Los_Angeles",
			ntfy_topic: ntfyTopic.trim() || null,
			pushover_user_key: pushoverUserKey.trim() || null,
			pushover_app_token: pushoverAppToken.trim() || null,
		});
	};

	const handleCreateNewProfile = (e: React.FormEvent) => {
		e.preventDefault();
		if (!newProfileName.trim()) return;

		createProfileMutation.mutate({
			name: newProfileName.trim(),
			schedule_enabled: false,
			schedule_cron: "0 9 * * *",
			schedule_timezone: "America/Los_Angeles",
		});
	};

	if (profileQuery.isLoading) {
		return <div className="text-slate-500 py-8">Loading interest profile...</div>;
	}

	return (
		<div className="space-y-6 max-w-4xl">
			<div>
				<h1 className="text-3xl font-bold tracking-tight text-slate-900">Interest Profile</h1>
				<p className="text-slate-500 mt-1">
					Configure your interest criteria, topic rules, scoring threshold, and push notification
					topic.
				</p>
			</div>

			{saveSuccess && (
				<div className="p-4 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-medium flex items-center gap-2">
					<CheckCircle2 className="h-4 w-4 text-emerald-600" />
					<span>{saveSuccess}</span>
				</div>
			)}

			{/* Category Profile Selector Tab Bar */}
			<div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-2 border-b border-slate-200">
				<div className="flex flex-wrap items-center gap-2">
					{profilesListQuery.data?.map((p) => {
						const isSelected = p.id === activeProfileId;
						return (
							<button
								key={p.id}
								type="button"
								onClick={() => setActiveProfileId(p.id)}
								className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center gap-1.5 ${
									isSelected
										? "bg-indigo-600 text-white shadow-xs"
										: "bg-white text-slate-700 hover:bg-slate-100 border border-slate-200"
								}`}
							>
								<Bookmark className="h-3.5 w-3.5" />
								<span>{p.name}</span>
								{p.is_default === 1 && (
									<span
										className={`text-[10px] px-1.5 py-0.2 rounded font-mono ${isSelected ? "bg-white/20 text-white" : "bg-slate-100 text-slate-500"}`}
									>
										Default
									</span>
								)}
							</button>
						);
					})}
				</div>

				<div className="flex items-center gap-2">
					<Button
						type="button"
						variant="default"
						size="sm"
						disabled={!activeProfileId || startProfileRunMutation.isPending}
						onClick={handleGenerateNow}
						className="text-xs bg-indigo-600 hover:bg-indigo-700 text-white gap-1.5"
					>
						<Play className="h-3.5 w-3.5" />
						{startProfileRunMutation.isPending ? "Generating..." : "Generate Now"}
					</Button>

					{activeProfile &&
						activeProfile.is_default !== 1 &&
						(profilesListQuery.data?.length || 0) > 1 && (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => {
									if (
										confirm(
											`Are you sure you want to delete category profile '${activeProfile.name}'?`,
										)
									) {
										deleteProfileMutation.mutate({ id: activeProfile.id });
									}
								}}
								className="text-xs text-rose-600 hover:text-rose-700 border-rose-200 hover:bg-rose-50 gap-1"
							>
								<Trash2 className="h-3.5 w-3.5" />
								Delete Category
							</Button>
						)}

					<Button
						type="button"
						variant="outline"
						size="sm"
						onClick={() => setShowNewProfileModal(true)}
						className="text-xs gap-1.5"
					>
						<Plus className="h-3.5 w-3.5" />
						New Category
					</Button>
				</div>
			</div>

			{/* New Category Modal */}
			{showNewProfileModal && (
				<div className="p-4 rounded-xl bg-indigo-50/80 border border-indigo-200 space-y-3 shadow-xs">
					<h3 className="text-sm font-bold text-indigo-950 flex items-center gap-2">
						<Plus className="h-4 w-4 text-indigo-600" />
						Create New Interest Category Profile
					</h3>
					<form
						onSubmit={handleCreateNewProfile}
						className="flex flex-col sm:flex-row items-center gap-3"
					>
						<Input
							placeholder="e.g. Tech & AI News, Personal Finance, Sports"
							value={newProfileName}
							onChange={(e) => setNewProfileName(e.target.value)}
							className="bg-white text-xs"
							required
						/>
						<div className="flex items-center gap-2 self-end sm:self-auto">
							<Button type="submit" size="sm" disabled={createProfileMutation.isPending}>
								{createProfileMutation.isPending ? "Creating..." : "Create Profile"}
							</Button>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => setShowNewProfileModal(false)}
							>
								Cancel
							</Button>
						</div>
					</form>
				</div>
			)}

			<form onSubmit={handleSubmit} className="space-y-6">
				{/* Identity & Push Notification */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg">Profile Identity & Push Notifications</CardTitle>
						<CardDescription>Configure ntfy, Pushover, or both for this profile.</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="grid gap-4 md:grid-cols-2">
							<div className="space-y-2">
								<Label htmlFor="name">Profile Name</Label>
								<Input
									id="name"
									placeholder="e.g. Primary Tech Digest"
									value={name}
									onChange={(e) => setName(e.target.value)}
									required
								/>
							</div>

							<div className="space-y-2">
								<Label htmlFor="ntfyTopic">ntfy.sh Topic Name</Label>
								<Input
									id="ntfyTopic"
									placeholder="e.g. my-custom-digest-topic"
									value={ntfyTopic}
									onChange={(e) => setNtfyTopic(e.target.value)}
								/>
								<p className="text-xs text-slate-500">
									Optional topic for ntfy push notifications when new digests arrive.
								</p>
							</div>
						</div>
						<div className="grid gap-4 md:grid-cols-2">
							<div className="space-y-2">
								<Label htmlFor="pushoverUserKey">Pushover user key</Label>
								<Input
									id="pushoverUserKey"
									type="password"
									autoComplete="off"
									value={pushoverUserKey}
									onChange={(e) => setPushoverUserKey(e.target.value)}
								/>
							</div>
							<div className="space-y-2">
								<Label htmlFor="pushoverAppToken">Pushover application API token</Label>
								<Input
									id="pushoverAppToken"
									type="password"
									autoComplete="off"
									value={pushoverAppToken}
									onChange={(e) => setPushoverAppToken(e.target.value)}
								/>
							</div>
						</div>
						<p className="text-xs text-slate-500">
							Both Pushover fields are required to send notifications. Clear either to disable
							Pushover.
						</p>
					</CardContent>
				</Card>

				{/* Interest Vectors (Keywords, Topics, Entities) */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg">Interest Criteria</CardTitle>
						<CardDescription>
							Optional vector embedding and lexical search criteria to prioritize stories matching
							your focus.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="p-3.5 rounded-lg bg-emerald-50/70 border border-emerald-100 text-xs text-emerald-950 space-y-1.5">
							<div className="font-semibold text-emerald-900 flex items-center gap-1.5">
								<span>💡 What happens if left blank? (Broad Curator Mode)</span>
							</div>
							<p className="leading-relaxed">
								You don't need to know what you want to read in advance! If you leave these fields
								empty, Vagus operates in <strong>Broad Curator Mode</strong> — digesting and
								summarizing the top story clusters across all your configured sources without
								filtering out topics.
							</p>
						</div>

						<div className="space-y-2">
							<Label htmlFor="keywords">Keywords</Label>
							<Input
								id="keywords"
								placeholder="e.g. artificial intelligence, LLM, rust, webassembly"
								value={keywords}
								onChange={(e) => setKeywords(e.target.value)}
							/>
							<p className="text-xs text-slate-500 leading-relaxed">
								<strong>Specific Terms:</strong> Comma-separated technical terms or jargon. Matching
								terms boost story cluster scores (+0.1 bonus per match) and shape vector similarity.
							</p>
						</div>

						<div className="space-y-2">
							<Label htmlFor="topics">Topics</Label>
							<Input
								id="topics"
								placeholder="e.g. Machine Learning, Cloud Architecture, Open Source"
								value={topics}
								onChange={(e) => setTopics(e.target.value)}
							/>
							<p className="text-xs text-slate-500 leading-relaxed">
								<strong>High-Level Domains:</strong> Comma-separated thematic categories to guide
								semantic vector matching for broad story selection.
							</p>
						</div>

						<div className="space-y-2">
							<Label htmlFor="entities">Entities</Label>
							<Input
								id="entities"
								placeholder="e.g. OpenAI, Anthropic, Apple, Google, Meta"
								value={entities}
								onChange={(e) => setEntities(e.target.value)}
							/>
							<p className="text-xs text-slate-500 leading-relaxed">
								<strong>Organizations & Brands:</strong> Comma-separated names of specific
								companies, products, or people to highlight when mentioned in articles.
							</p>
						</div>
					</CardContent>
				</Card>

				{/* Hard Include & Exclude Rules */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg">Include & Exclude Rules</CardTitle>
						<CardDescription>
							Deterministic keyword filters that force or block story cluster selection regardless
							of vector similarity scores.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="p-3.5 rounded-lg bg-blue-50/60 border border-blue-100 text-xs text-blue-950 space-y-1.5">
							<div className="font-semibold text-blue-900 flex items-center gap-1.5">
								<span>💡 How Rule Filtering Works</span>
							</div>
							<p className="leading-relaxed">
								Rules are evaluated against the synthesized title and content of each story cluster
								during the scoring phase of a pipeline run.
							</p>
						</div>

						<div className="space-y-2">
							<Label htmlFor="includeRules">Include Rules (Force Match)</Label>
							<Input
								id="includeRules"
								placeholder="e.g. breakthrough, release, open source"
								value={includeRules}
								onChange={(e) => setIncludeRules(e.target.value)}
							/>
							<p className="text-xs text-slate-500 leading-relaxed">
								<strong>Force Include:</strong> Comma-separated terms. Any story cluster containing
								these words/phrases will be automatically selected for your digest, bypassing vector
								similarity checks (unless blocked by an exclude rule).
							</p>
						</div>

						<div className="space-y-2">
							<Label htmlFor="excludeRules">Exclude Rules (Block Match)</Label>
							<Input
								id="excludeRules"
								placeholder="e.g. crypto, NFT, sponsored, job post"
								value={excludeRules}
								onChange={(e) => setExcludeRules(e.target.value)}
							/>
							<p className="text-xs text-slate-500 leading-relaxed">
								<strong>Hard Block:</strong> Comma-separated terms. Any story cluster containing
								these words/phrases is immediately discarded and will never appear in your digest,
								regardless of its vector relevance score.
							</p>
						</div>
					</CardContent>
				</Card>

				{/* Clustering & Scoring Settings */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg">Scoring & Clustering Settings</CardTitle>
						<CardDescription>
							Adjust vector embedding cosine similarity thresholds and cluster limits for digest
							synthesis.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-6">
						<div className="p-3.5 rounded-lg bg-indigo-50/60 border border-indigo-100 text-xs text-indigo-950 space-y-1.5">
							<div className="font-semibold text-indigo-900 flex items-center gap-1.5">
								<span>🧠 Vector Scoring & Threshold Tuning</span>
							</div>
							<p className="leading-relaxed">
								Your Interest Criteria (keywords, topics, entities) are compiled into a dense vector
								embedding representation. During each pipeline run, story cluster embeddings are
								compared against your profile using cosine similarity (0.00 to 1.00).
							</p>
						</div>

						<div className="space-y-2">
							<div className="flex items-center justify-between">
								<Label htmlFor="similarityThreshold">
									Similarity Threshold ({similarityThreshold.toFixed(2)})
								</Label>
								<span className="text-xs text-slate-600 font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 border border-slate-200">
									{similarityThreshold < 0.5
										? "Low (Broader Matching)"
										: similarityThreshold > 0.8
											? "High (Strict Direct Match)"
											: "Balanced Relevance"}
								</span>
							</div>
							<input
								id="similarityThreshold"
								type="range"
								min="0.0"
								max="1.0"
								step="0.05"
								value={similarityThreshold}
								onChange={(e) => setSimilarityThreshold(parseFloat(e.target.value))}
								className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-slate-900"
							/>
							<div className="flex justify-between text-xs text-slate-400 font-mono pt-0.5">
								<span>0.00 (Loose / Broad)</span>
								<span>0.50 (Default)</span>
								<span>1.00 (Exact Semantic)</span>
							</div>
							<p className="text-xs text-slate-500 leading-relaxed pt-1">
								<strong>Threshold Controls:</strong> Sets the minimum similarity score required for
								a story cluster to qualify for your digest. Lower values (e.g.{" "}
								<code>0.40 - 0.60</code>) capture broader industry context; higher values (e.g.{" "}
								<code>0.75 - 0.90</code>) require strict topical alignment.
							</p>
						</div>

						<div className="grid grid-cols-1 md:grid-cols-2 gap-5">
							<div className="space-y-2">
								<Label htmlFor="minClusterCount">Minimum Cluster Count</Label>
								<Input
									id="minClusterCount"
									type="number"
									min={1}
									max={50}
									value={minClusterCount}
									onChange={(e) => setMinClusterCount(parseInt(e.target.value, 10) || 1)}
									required
								/>
								<p className="text-xs text-slate-500 leading-relaxed">
									<strong>Minimum Threshold:</strong> If fewer than N qualifying stories exist
									during a run cycle, digest creation is suppressed to avoid thin reports.
								</p>
							</div>

							<div className="space-y-2">
								<Label htmlFor="maxClusterCap">Max Cluster Cap</Label>
								<Input
									id="maxClusterCap"
									type="number"
									min={1}
									max={100}
									value={maxClusterCap}
									onChange={(e) => setMaxClusterCap(parseInt(e.target.value, 10) || 1)}
									required
								/>
								<p className="text-xs text-slate-500 leading-relaxed">
									<strong>Digest Size Limit:</strong> Maximum number of top-scoring story clusters
									included in a single briefing digest cycle.
								</p>
							</div>
						</div>
					</CardContent>
				</Card>

				{/* Automatic Digest Schedule */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg flex items-center gap-2">
							<Clock className="h-5 w-5 text-indigo-600" />
							Automatic Digest Schedule
						</CardTitle>
						<CardDescription>
							Configure automated cron schedule and timezone for this category profile's digest
							generation.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-4">
						<div className="p-3.5 rounded-lg bg-indigo-50/60 border border-indigo-100 text-xs text-indigo-950 space-y-1.5">
							<div className="font-semibold text-indigo-900 flex items-center gap-1.5">
								<span>🌐 Global Preparation & Profile Schedules</span>
							</div>
							<p className="leading-relaxed">
								Article ingestion and content extraction run globally. This schedule automatically
								generates and evaluates this profile's digest from globally prepared content.
							</p>
						</div>

						<div className="flex items-center gap-3 pt-1">
							<input
								type="checkbox"
								id="scheduleEnabled"
								checked={scheduleEnabled}
								onChange={(e) => setScheduleEnabled(e.target.checked)}
								className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
							/>
							<Label
								htmlFor="scheduleEnabled"
								className="font-medium text-slate-900 cursor-pointer text-sm"
							>
								Enable Automatic Digest Schedule
							</Label>
						</div>

						<div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-2">
							<div className="space-y-2">
								<Label htmlFor="scheduleCron">Cron Expression</Label>
								<Input
									id="scheduleCron"
									placeholder="0 9 * * *"
									value={scheduleCron}
									onChange={(e) => setScheduleCron(e.target.value)}
									disabled={!scheduleEnabled}
									className="font-mono text-xs"
								/>
								<p className="text-xs text-slate-500 leading-relaxed">
									Standard 5-field cron expression (e.g. <code>0 9 * * *</code> for 9:00 AM daily,{" "}
									<code>0 8,18 * * *</code> for twice daily).
								</p>
							</div>

							<div className="space-y-2">
								<Label htmlFor="scheduleTimezone">IANA Timezone</Label>
								<Input
									id="scheduleTimezone"
									placeholder="America/Los_Angeles"
									value={scheduleTimezone}
									onChange={(e) => setScheduleTimezone(e.target.value)}
									disabled={!scheduleEnabled}
									className="font-mono text-xs"
								/>
								<p className="text-xs text-slate-500 leading-relaxed">
									Valid IANA timezone identifier (e.g. <code>America/Los_Angeles</code>,{" "}
									<code>America/New_York</code>, <code>UTC</code>).
								</p>
							</div>
						</div>

						<div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
							<div>
								<div className="text-xs font-semibold text-slate-800">Manual Digest Generation</div>
								<div className="text-xs text-slate-500">
									Generate a digest immediately for <strong>{name || "this profile"}</strong> using
									persisted settings and prepared articles, even when schedule is disabled.
								</div>
							</div>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={!activeProfileId || startProfileRunMutation.isPending}
								onClick={handleGenerateNow}
								className="text-xs gap-1.5 border-indigo-200 text-indigo-700 hover:bg-indigo-50 flex-shrink-0"
							>
								<Play className="h-3.5 w-3.5 text-indigo-600" />
								{startProfileRunMutation.isPending ? "Generating..." : "Generate Digest Now"}
							</Button>
						</div>

						{generateFeedback && (
							<div
								className={`p-3 rounded-md text-xs font-medium flex items-center gap-2 ${
									generateFeedback.type === "success"
										? "bg-emerald-50 border border-emerald-200 text-emerald-800"
										: generateFeedback.type === "skipped"
											? "bg-amber-50 border border-amber-200 text-amber-800"
											: "bg-rose-50 border border-rose-200 text-rose-800"
								}`}
							>
								{generateFeedback.type === "success" && (
									<CheckCircle2 className="h-4 w-4 text-emerald-600 flex-shrink-0" />
								)}
								{generateFeedback.type === "skipped" && (
									<AlertTriangle className="h-4 w-4 text-amber-600 flex-shrink-0" />
								)}
								{generateFeedback.type === "error" && (
									<AlertCircle className="h-4 w-4 text-rose-600 flex-shrink-0" />
								)}
								<span>{generateFeedback.message}</span>
							</div>
						)}
					</CardContent>
				</Card>

				{/* Source Weightings & Feedback Adaptation Card */}
				<Card>
					<CardHeader>
						<CardTitle className="text-lg flex items-center gap-2">
							<Sliders className="h-5 w-5 text-indigo-600" />
							Source Weightings & Preference Adaptation
						</CardTitle>
						<CardDescription>
							Active source score multipliers and topic preferences learned from your thumbs up/down
							votes.
						</CardDescription>
					</CardHeader>
					<CardContent className="space-y-6">
						{feedbackQuery.isLoading ? (
							<p className="text-xs text-slate-500">Loading adaptation preferences...</p>
						) : (
							<>
								{/* Preference Vector Active Badges & Taxonomy Projections */}
								<div className="space-y-3">
									<div className="flex flex-wrap items-center gap-2">
										{feedbackQuery.data?.hasPositiveVector ? (
											<span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 shadow-2xs">
												<ThumbsUp className="h-3.5 w-3.5 text-emerald-600" />
												Active Positive Preference Vector (Boosts Liked Topics)
											</span>
										) : null}
										{feedbackQuery.data?.hasNegativeVector ? (
											<span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-rose-50 text-rose-800 border border-rose-200 shadow-2xs">
												<ThumbsDown className="h-3.5 w-3.5 text-rose-600" />
												Active Negative Vector (Suppresses Disliked Topics)
											</span>
										) : null}
										{!feedbackQuery.data?.hasPositiveVector &&
											!feedbackQuery.data?.hasNegativeVector && (
												<span className="text-xs text-slate-400 italic">
													No topic preference vectors trained yet. Vote thumbs up or down on stories
													in Digest Reader to adapt topic scoring.
												</span>
											)}
									</div>

									{/* Method B: Inferred Taxonomy Category Vector Projections */}
									{((feedbackQuery.data?.positiveProjections?.length || 0) > 0 ||
										(feedbackQuery.data?.negativeProjections?.length || 0) > 0) && (
										<div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
											{feedbackQuery.data?.positiveProjections &&
												feedbackQuery.data.positiveProjections.length > 0 && (
													<div className="space-y-1.5">
														<div className="font-bold text-emerald-900 flex items-center gap-1.5">
															<ThumbsUp className="h-3.5 w-3.5 text-emerald-600" />
															<span>Inferred Boosted Domains (Vector Match)</span>
														</div>
														<ul className="space-y-1">
															{feedbackQuery.data.positiveProjections.slice(0, 3).map((p, idx) => (
																<li
																	key={idx}
																	className="flex items-center justify-between text-slate-700 font-medium"
																>
																	<span className="truncate mr-2">• {p.category}</span>
																	<span className="font-mono text-[11px] text-emerald-700 bg-emerald-100/80 px-1.5 py-0.5 rounded font-bold flex-shrink-0">
																		{p.matchPercentage} (+0.20)
																	</span>
																</li>
															))}
														</ul>
													</div>
												)}

											{feedbackQuery.data?.negativeProjections &&
												feedbackQuery.data.negativeProjections.length > 0 && (
													<div className="space-y-1.5">
														<div className="font-bold text-rose-900 flex items-center gap-1.5">
															<ThumbsDown className="h-3.5 w-3.5 text-rose-600" />
															<span>Inferred Suppressed Domains (Vector Match)</span>
														</div>
														<ul className="space-y-1">
															{feedbackQuery.data.negativeProjections.slice(0, 3).map((p, idx) => (
																<li
																	key={idx}
																	className="flex items-center justify-between text-slate-700 font-medium"
																>
																	<span className="truncate mr-2">• {p.category}</span>
																	<span className="font-mono text-[11px] text-rose-700 bg-rose-100/80 px-1.5 py-0.5 rounded font-bold flex-shrink-0">
																		{p.matchPercentage} (-0.30)
																	</span>
																</li>
															))}
														</ul>
													</div>
												)}
										</div>
									)}
								</div>

								{/* Sub-section 1: Story Cluster Feedback */}
								<div className="space-y-2">
									<h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
										<span>
											Story Topic Feedback ({feedbackQuery.data?.clusterFeedback?.length || 0})
										</span>
									</h4>

									{!feedbackQuery.data?.clusterFeedback ||
									feedbackQuery.data.clusterFeedback.length === 0 ? (
										<div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
											No story topic votes recorded yet.
										</div>
									) : (
										<div className="space-y-2">
											{feedbackQuery.data.clusterFeedback.map((cf) => (
												<div
													key={cf.id}
													className="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 bg-white text-xs gap-3"
												>
													<div className="flex items-center gap-2 flex-1 min-w-0 flex-wrap">
														{cf.vote === 1 ? (
															<span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200 flex-shrink-0 flex items-center gap-1">
																<ThumbsUp className="h-3 w-3" /> +0.20 Boost
															</span>
														) : (
															<span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800 border border-rose-200 flex-shrink-0 flex items-center gap-1">
																<ThumbsDown className="h-3 w-3" /> -0.30 Penalty
															</span>
														)}
														{cf.topicCategory && (
															<span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-indigo-50 text-indigo-800 border border-indigo-200/80">
																{cf.topicCategory}
															</span>
														)}
														<span className="font-semibold text-slate-800 truncate">
															{cf.title}
														</span>
													</div>

													<Button
														type="button"
														variant="ghost"
														size="sm"
														onClick={() =>
															voteClusterMutation.mutate({
																clusterId: Number(cf.clusterId),
																vote: 0,
															})
														}
														className="text-[11px] text-slate-500 hover:text-slate-800 h-7 px-2 gap-1 flex-shrink-0"
													>
														<RotateCcw className="h-3 w-3" />
														Clear Vote
													</Button>
												</div>
											))}
										</div>
									)}
								</div>

								{/* Sub-section 2: Source Weight Multipliers */}
								<div className="space-y-2 pt-2 border-t border-slate-100">
									<h4 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
										<span>
											Source Weight Overrides ({feedbackQuery.data?.sourceWeights?.length || 0})
										</span>
									</h4>

									{!feedbackQuery.data?.sourceWeights ||
									feedbackQuery.data.sourceWeights.length === 0 ? (
										<div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500 text-center">
											No custom source weightings configured yet. Use the thumbs up/down buttons on
											sources in the Sources tab to adjust weights.
										</div>
									) : (
										<div className="space-y-2">
											{feedbackQuery.data.sourceWeights.map((sw) => {
												let statusPill = `${sw.weight.toFixed(1)}x`;
												let statusClass = "bg-slate-100 text-slate-700 border-slate-200";

												if (sw.weight <= 0.1) {
													statusPill = "0.0x (Muted)";
													statusClass = "bg-rose-100 text-rose-800 border-rose-200 font-bold";
												} else if (sw.weight > 1.0) {
													statusPill = `${sw.weight.toFixed(1)}x (Boosted)`;
													statusClass =
														"bg-emerald-100 text-emerald-800 border-emerald-200 font-bold";
												} else if (sw.weight < 1.0) {
													statusPill = `${sw.weight.toFixed(1)}x (Lowered)`;
													statusClass = "bg-amber-100 text-amber-800 border-amber-200 font-bold";
												}

												return (
													<div
														key={sw.source_id}
														className="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 bg-white text-xs"
													>
														<div className="flex items-center gap-2">
															<span className="font-semibold text-slate-800">{sw.source_name}</span>
															<span
																className={`px-2 py-0.5 rounded-full border text-[11px] ${statusClass}`}
															>
																{statusPill}
															</span>
														</div>

														<Button
															type="button"
															variant="ghost"
															size="sm"
															onClick={() =>
																voteSourceMutation.mutate({ sourceId: sw.source_id, vote: 0 })
															}
															className="text-[11px] text-slate-500 hover:text-slate-800 h-7 px-2 gap-1"
														>
															<RotateCcw className="h-3 w-3" />
															Reset Weight
														</Button>
													</div>
												);
											})}
										</div>
									)}
								</div>
							</>
						)}
					</CardContent>
				</Card>

				<div className="flex items-center justify-end gap-4 pt-2">
					<Button type="submit" size="lg" disabled={updateProfileMutation.isPending}>
						{updateProfileMutation.isPending ? "Saving Profile..." : "Save Interest Profile"}
					</Button>
				</div>
			</form>
		</div>
	);
};
