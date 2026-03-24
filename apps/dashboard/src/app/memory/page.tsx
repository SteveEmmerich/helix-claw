"use client";

import { useEffect, useMemo, useState } from "react";
import {
  gatewayClient,
  type MemoryEpisode,
  type MemoryFact,
  type MemoryProcedure,
  type MemorySearchResult,
  type MemoryStats,
} from "@/lib/gateway-client";

const factTabs = ["All", "person", "preference", "project", "rule", "fact"] as const;

export default function MemoryPage() {
  const [facts, setFacts] = useState<MemoryFact[]>([]);
  const [episodes, setEpisodes] = useState<MemoryEpisode[]>([]);
  const [procedures, setProcedures] = useState<MemoryProcedure[]>([]);
  const [stats, setStats] = useState<MemoryStats | null>(null);
  const [activeTab, setActiveTab] = useState<(typeof factTabs)[number]>("All");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MemorySearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [newFact, setNewFact] = useState({ content: "", category: "fact", importance: 0.5 });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      gatewayClient.memoryFacts(),
      gatewayClient.memoryEpisodes(),
      gatewayClient.memoryProcedures(),
      gatewayClient.memory(),
    ]).then((results) => {
      if (!active) return;
      const [factsRes, episodesRes, proceduresRes, memoryRes] = results;
      const errors: string[] = [];

      if (factsRes.status === "fulfilled") setFacts(factsRes.value.facts);
      else errors.push(factsRes.reason instanceof Error ? factsRes.reason.message : String(factsRes.reason));

      if (episodesRes.status === "fulfilled") setEpisodes(episodesRes.value.episodes);
      else errors.push(episodesRes.reason instanceof Error ? episodesRes.reason.message : String(episodesRes.reason));

      if (proceduresRes.status === "fulfilled") setProcedures(proceduresRes.value.procedures);
      else errors.push(proceduresRes.reason instanceof Error ? proceduresRes.reason.message : String(proceduresRes.reason));

      if (memoryRes.status === "fulfilled") setStats(memoryRes.value.stats);
      else errors.push(memoryRes.reason instanceof Error ? memoryRes.reason.message : String(memoryRes.reason));

      if (errors.length > 0 && factsRes.status !== "fulfilled" && episodesRes.status !== "fulfilled" && proceduresRes.status !== "fulfilled") {
        const message = errors.join(" | ");
        console.error("[memory] Load failed:", message);
        setError(message);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  if (error) {
    return <div className="p-6 text-sm text-red-400">{`Memory error: ${error}`}</div>;
  }

  const filteredFacts = useMemo(() => {
    if (activeTab === "All") return facts;
    return facts.filter((fact) => fact.category === activeTab);
  }, [facts, activeTab]);

  const episodesByDate = useMemo(() => {
    const map = new Map<string, MemoryEpisode[]>();
    for (const episode of episodes) {
      const list = map.get(episode.date) ?? [];
      list.push(episode);
      map.set(episode.date, list);
    }
    return Array.from(map.entries()).sort((a, b) => (a[0] < b[0] ? 1 : -1));
  }, [episodes]);

  const handleSearch = async () => {
    if (!searchQuery.trim()) return;
    const res = await gatewayClient.memorySearch(searchQuery.trim());
    setSearchResults(res.results ?? []);
    setSearchOpen(true);
  };

  const handleExport = async () => {
    const res = await gatewayClient.memoryExport();
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "MEMORY.md";
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleAddFact = async () => {
    if (!newFact.content.trim()) return;
    const result = await gatewayClient.memoryRemember({
      content: newFact.content.trim(),
      memoryType: "fact",
      importance: newFact.importance,
      category: newFact.category,
    });
    if (!result.ok) return;
    const updated = await gatewayClient.memoryFacts();
    setFacts(updated.facts);
    setNewFact({ content: "", category: "fact", importance: 0.5 });
    setAddOpen(false);
  };

  const handleDelete = async (id: string) => {
    await gatewayClient.memoryDelete(id);
    const [factsRes, episodesRes, proceduresRes] = await Promise.all([
      gatewayClient.memoryFacts(),
      gatewayClient.memoryEpisodes(),
      gatewayClient.memoryProcedures(),
    ]);
    setFacts(factsRes.facts);
    setEpisodes(episodesRes.episodes);
    setProcedures(proceduresRes.procedures);
  };

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-1 items-center gap-3">
          <input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSearch();
            }}
            placeholder="Search memory..."
            className="w-full max-w-md rounded-md border border-panel2 bg-panel px-3 py-2 text-sm text-text"
          />
          <button
            onClick={handleSearch}
            className="rounded-md border border-panel2 bg-panel2 px-3 py-2 text-sm text-muted hover:text-text"
          >
            Search
          </button>
          <button
            onClick={handleExport}
            className="rounded-md border border-panel2 bg-panel2 px-3 py-2 text-sm text-muted hover:text-text"
          >
            Export
          </button>
          <button
            onClick={() => setAddOpen((v) => !v)}
            className="rounded-md bg-green-400 px-3 py-2 text-sm font-semibold text-black"
          >
            Add fact
          </button>
        </div>
        <div className="text-xs text-muted">
          {stats
            ? `${stats.facts} facts · ${stats.episodes} episodes · ${stats.procedures} procedures · embedding: ${stats.providerId}`
            : "Loading stats..."}
        </div>
      </div>

      {addOpen ? (
        <div className="rounded-md border border-panel2 bg-panel2 p-4">
          <div className="mb-2 text-sm font-semibold">Add a fact</div>
          <div className="flex flex-wrap gap-3">
            <input
              value={newFact.content}
              onChange={(e) => setNewFact({ ...newFact, content: e.target.value })}
              placeholder="Fact content"
              className="flex-1 rounded-md border border-panel bg-panel px-3 py-2 text-sm text-text"
            />
            <select
              value={newFact.category}
              onChange={(e) => setNewFact({ ...newFact, category: e.target.value })}
              className="rounded-md border border-panel bg-panel px-3 py-2 text-sm text-text"
            >
              {factTabs
                .filter((tab) => tab !== "All")
                .map((tab) => (
                  <option key={tab} value={tab}>
                    {tab}
                  </option>
                ))}
            </select>
            <input
              type="number"
              min={0}
              max={1}
              step={0.1}
              value={newFact.importance}
              onChange={(e) => setNewFact({ ...newFact, importance: Number(e.target.value) })}
              className="w-24 rounded-md border border-panel bg-panel px-3 py-2 text-sm text-text"
            />
            <button
              onClick={handleAddFact}
              className="rounded-md bg-green-400 px-3 py-2 text-sm font-semibold text-black"
            >
              Save
            </button>
          </div>
        </div>
      ) : null}

      <div className="grid h-full grid-cols-1 gap-6 lg:grid-cols-3">
        <section className="flex h-full flex-col gap-3 rounded-md border border-panel2 bg-panel p-4">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold">Facts</div>
            <div className="flex gap-2 text-xs text-muted">
              {factTabs.map((tab) => (
                <button
                  key={tab}
                  onClick={() => setActiveTab(tab)}
                  className={`rounded-full px-2 py-1 ${
                    activeTab === tab ? "bg-green-400 text-black" : "bg-panel2 text-muted"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>
          </div>
          <div className="flex-1 space-y-3 overflow-auto">
            {filteredFacts.map((fact) => (
              <div key={fact.id} className="rounded-md border border-panel2 bg-panel2 p-3">
                <div className="text-sm text-text">{fact.content}</div>
                <div className="mt-2 flex items-center justify-between text-xs text-muted">
                  <span>{fact.category}</span>
                  <span>{fact.source}</span>
                </div>
                <div className="mt-2 h-1 w-full rounded-full bg-panel">
                  <div
                    className={`h-1 rounded-full ${
                      fact.hotScore > 0.7
                        ? "bg-green-400"
                        : fact.hotScore > 0.3
                          ? "bg-yellow-400"
                          : "bg-red-500"
                    }`}
                    style={{ width: `${Math.min(1, fact.hotScore) * 100}%` }}
                  />
                </div>
                <button
                  onClick={() => handleDelete(fact.id)}
                  className="mt-2 text-xs text-red-400 hover:text-red-300"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </section>

        <section className="flex h-full flex-col gap-3 rounded-md border border-panel2 bg-panel p-4">
          <div className="text-sm font-semibold">Procedures</div>
          <div className="flex-1 space-y-3 overflow-auto">
            {procedures.map((proc) => (
              <div key={proc.id} className="rounded-md border border-panel2 bg-panel2 p-3">
                <div className="text-sm font-semibold text-text">{proc.title}</div>
                <div className="mt-2 text-sm text-muted">{proc.content}</div>
                {proc.context ? <div className="mt-2 text-xs text-muted">{proc.context}</div> : null}
                <div className="mt-2 flex items-center justify-between text-xs text-muted">
                  <span>Used {proc.usageCount} times</span>
                  <button
                    onClick={() => handleDelete(proc.id)}
                    className="text-xs text-red-400 hover:text-red-300"
                  >
                    Delete
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="flex h-full flex-col gap-3 rounded-md border border-panel2 bg-panel p-4">
          <div className="text-sm font-semibold">Episodes</div>
          <div className="flex-1 space-y-4 overflow-auto">
            {episodesByDate.map(([date, items]) => (
              <div key={date}>
                <div className="mb-2 text-xs text-muted">{date}</div>
                <div className="space-y-2">
                  {items.map((episode) => (
                    <div key={episode.id} className="rounded-md border border-panel2 bg-panel2 p-3">
                      <div className="text-sm text-text">{episode.summary}</div>
                      {episode.outcome ? (
                        <div className="mt-2 text-xs italic text-muted">{episode.outcome}</div>
                      ) : null}
                      <div className="mt-2 flex items-center justify-between text-xs text-muted">
                        <span>{episode.channel ?? ""}</span>
                        <button
                          onClick={() => handleDelete(episode.id)}
                          className="text-xs text-red-400 hover:text-red-300"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>

      {searchOpen ? (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/70 p-6">
          <div className="w-full max-w-2xl rounded-md border border-panel2 bg-panel p-4">
            <div className="flex items-center justify-between">
              <div className="text-sm font-semibold">Search results</div>
              <button
                onClick={() => setSearchOpen(false)}
                className="text-xs text-muted hover:text-text"
              >
                Close
              </button>
            </div>
            <div className="mt-4 space-y-3">
              {searchResults.length === 0 ? (
                <div className="text-sm text-muted">No results.</div>
              ) : (
                searchResults.map((result) => (
                  <div key={result.id} className="rounded-md border border-panel2 bg-panel2 p-3">
                    <div className="text-sm text-text">{result.content}</div>
                    <div className="mt-2 flex items-center justify-between text-xs text-muted">
                      <span>{result.memoryType.toUpperCase()}</span>
                      <span>{result.score.toFixed(2)}</span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
