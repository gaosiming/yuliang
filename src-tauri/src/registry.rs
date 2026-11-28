use crate::models::{ProviderCategory, ProviderSpec, QuotaTier};

/// Built-in extensible registry covering 38+ major global, Chinese, relay/aggregator,
/// coding-tool, cloud, and local LLM providers on the market.
pub fn builtin_providers() -> Vec<ProviderSpec> {
    vec![
        // ================= Global Major APIs =================
        spec(
            "openai",
            "OpenAI",
            ProviderCategory::GlobalApi,
            &["OPENAI_API_KEY", "OPENAI_ADMIN_KEY"],
            &["sk-proj-", "sk-svcacct-", "sk-admin-"],
            Some("https://api.openai.com/v1"),
            Some("https://api.openai.com/v1/organization/costs"),
            Some("https://api.openai.com/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://platform.openai.com/usage",
            true,
            "#10a37f",
        ),
        spec(
            "anthropic",
            "Anthropic (Claude API)",
            ProviderCategory::GlobalApi,
            &["ANTHROPIC_API_KEY", "ANTHROPIC_ADMIN_API_KEY"],
            &["sk-ant-api", "sk-ant-admin"],
            Some("https://api.anthropic.com/v1"),
            Some("https://api.anthropic.com/v1/organizations/cost_report"),
            Some("https://api.anthropic.com/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.anthropic.com/settings/billing",
            false,
            "#d97757",
        ),
        spec(
            "gemini",
            "Google Gemini / AI Studio",
            ProviderCategory::GlobalApi,
            &["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY"],
            &["AIza"],
            Some("https://generativelanguage.googleapis.com/v1beta"),
            None,
            Some("https://generativelanguage.googleapis.com/v1beta/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://aistudio.google.com/apikey",
            false,
            "#4285f4",
        ),
        spec(
            "xai",
            "xAI (Grok)",
            ProviderCategory::GlobalApi,
            &["XAI_API_KEY", "GROK_API_KEY"],
            &["xai-"],
            Some("https://api.x.ai/v1"),
            None,
            Some("https://api.x.ai/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.x.ai/",
            false,
            "#1f2937",
        ),
        spec(
            "groq",
            "Groq",
            ProviderCategory::GlobalApi,
            &["GROQ_API_KEY"],
            &["gsk_"],
            Some("https://api.groq.com/openai/v1"),
            None,
            Some("https://api.groq.com/openai/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.groq.com/settings/limits",
            false,
            "#f55036",
        ),
        spec(
            "mistral",
            "Mistral AI",
            ProviderCategory::GlobalApi,
            &["MISTRAL_API_KEY"],
            &[],
            Some("https://api.mistral.ai/v1"),
            None,
            Some("https://api.mistral.ai/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.mistral.ai/billing",
            false,
            "#ff7000",
        ),
        spec(
            "cohere",
            "Cohere",
            ProviderCategory::GlobalApi,
            &["COHERE_API_KEY", "CO_API_KEY"],
            &[],
            Some("https://api.cohere.com/v2"),
            None,
            Some("https://api.cohere.com/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://dashboard.cohere.com/billing",
            false,
            "#39594d",
        ),
        spec(
            "perplexity",
            "Perplexity",
            ProviderCategory::GlobalApi,
            &["PERPLEXITY_API_KEY", "PPLX_API_KEY"],
            &["pplx-"],
            Some("https://api.perplexity.ai"),
            None,
            None,
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://www.perplexity.ai/settings/api",
            false,
            "#20808d",
        ),
        spec(
            "together",
            "Together AI",
            ProviderCategory::GlobalApi,
            &["TOGETHER_API_KEY", "TOGETHERAI_API_KEY"],
            &[],
            Some("https://api.together.xyz/v1"),
            None,
            Some("https://api.together.xyz/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://api.together.xyz/settings/billing",
            false,
            "#0f6fff",
        ),
        spec(
            "fireworks",
            "Fireworks AI",
            ProviderCategory::GlobalApi,
            &["FIREWORKS_API_KEY"],
            &["fw_"],
            Some("https://api.fireworks.ai/inference/v1"),
            None,
            Some("https://api.fireworks.ai/inference/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://fireworks.ai/account/billing",
            false,
            "#6d28d9",
        ),
        spec(
            "replicate",
            "Replicate",
            ProviderCategory::GlobalApi,
            &["REPLICATE_API_TOKEN", "REPLICATE_API_KEY"],
            &["r8_"],
            Some("https://api.replicate.com/v1"),
            None,
            Some("https://api.replicate.com/v1/account"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://replicate.com/account/billing",
            false,
            "#111827",
        ),
        spec(
            "huggingface",
            "Hugging Face",
            ProviderCategory::GlobalApi,
            &["HF_TOKEN", "HUGGINGFACE_API_KEY", "HUGGINGFACEHUB_API_TOKEN"],
            &["hf_"],
            Some("https://huggingface.co/api"),
            Some("https://huggingface.co/api/whoami-v2"),
            None,
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://huggingface.co/settings/billing",
            false,
            "#eab308",
        ),
        spec(
            "deepinfra",
            "DeepInfra",
            ProviderCategory::GlobalApi,
            &["DEEPINFRA_API_KEY", "DEEPINFRA_TOKEN"],
            &[],
            Some("https://api.deepinfra.com/v1/openai"),
            None,
            Some("https://api.deepinfra.com/v1/openai/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://deepinfra.com/dash/usage",
            false,
            "#2563eb",
        ),
        spec(
            "cerebras",
            "Cerebras",
            ProviderCategory::GlobalApi,
            &["CEREBRAS_API_KEY"],
            &["csk-"],
            Some("https://api.cerebras.ai/v1"),
            None,
            Some("https://api.cerebras.ai/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://cloud.cerebras.ai/",
            false,
            "#ea580c",
        ),
        spec(
            "sambanova",
            "SambaNova",
            ProviderCategory::GlobalApi,
            &["SAMBANOVA_API_KEY"],
            &[],
            Some("https://api.sambanova.ai/v1"),
            None,
            Some("https://api.sambanova.ai/v1/models"),
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://cloud.sambanova.ai/",
            false,
            "#7c3aed",
        ),
        // ================= Chinese Major APIs =================
        spec(
            "deepseek",
            "DeepSeek",
            ProviderCategory::ChinaApi,
            &["DEEPSEEK_API_KEY"],
            &[],
            Some("https://api.deepseek.com"),
            Some("https://api.deepseek.com/user/balance"),
            Some("https://api.deepseek.com/models"),
            "CNY",
            QuotaTier::Tier1OfficialApi,
            "https://platform.deepseek.com/usage",
            false,
            "#4d6bfe",
        ),
        spec(
            "moonshot",
            "Moonshot (Kimi)",
            ProviderCategory::ChinaApi,
            &["MOONSHOT_API_KEY", "KIMI_API_KEY"],
            &[],
            Some("https://api.moonshot.cn/v1"),
            Some("https://api.moonshot.cn/v1/users/me/balance"),
            Some("https://api.moonshot.cn/v1/models"),
            "CNY",
            QuotaTier::Tier1OfficialApi,
            "https://platform.moonshot.cn/console/account",
            false,
            "#0ea5e9",
        ),
        spec(
            "siliconflow",
            "硅基流动 (SiliconFlow)",
            ProviderCategory::ChinaApi,
            &["SILICONFLOW_API_KEY", "SILICONCLOUD_API_KEY"],
            &[],
            Some("https://api.siliconflow.cn/v1"),
            Some("https://api.siliconflow.cn/v1/user/info"),
            Some("https://api.siliconflow.cn/v1/models"),
            "CNY",
            QuotaTier::Tier1OfficialApi,
            "https://cloud.siliconflow.cn/account/ak",
            false,
            "#6366f1",
        ),
        spec(
            "zhipu",
            "智谱 AI (GLM / BigModel)",
            ProviderCategory::ChinaApi,
            &["ZHIPUAI_API_KEY", "ZHIPU_API_KEY", "BIGMODEL_API_KEY"],
            &[],
            Some("https://open.bigmodel.cn/api/paas/v4"),
            None,
            Some("https://open.bigmodel.cn/api/paas/v4/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://open.bigmodel.cn/finance-center/overview",
            false,
            "#3b82f6",
        ),
        spec(
            "dashscope",
            "阿里通义千问 (DashScope)",
            ProviderCategory::ChinaApi,
            &["DASHSCOPE_API_KEY", "QWEN_API_KEY"],
            &[],
            Some("https://dashscope.aliyuncs.com/compatible-mode/v1"),
            None,
            Some("https://dashscope.aliyuncs.com/compatible-mode/v1/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://bailian.console.aliyun.com/",
            false,
            "#ff6a00",
        ),
        spec(
            "volcengine_ark",
            "火山方舟 / 豆包 (Ark)",
            ProviderCategory::ChinaApi,
            &["ARK_API_KEY", "VOLCENGINE_API_KEY", "DOUBAO_API_KEY"],
            &[],
            Some("https://ark.cn-beijing.volces.com/api/v3"),
            None,
            Some("https://ark.cn-beijing.volces.com/api/v3/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.volcengine.com/ark",
            false,
            "#2563eb",
        ),
        spec(
            "minimax",
            "MiniMax",
            ProviderCategory::ChinaApi,
            &["MINIMAX_API_KEY"],
            &[],
            Some("https://api.minimax.chat/v1"),
            None,
            Some("https://api.minimax.chat/v1/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://platform.minimaxi.com/",
            false,
            "#ec4899",
        ),
        spec(
            "hunyuan",
            "腾讯混元 (Hunyuan)",
            ProviderCategory::ChinaApi,
            &["HUNYUAN_API_KEY"],
            &[],
            Some("https://api.hunyuan.cloud.tencent.com/v1"),
            None,
            Some("https://api.hunyuan.cloud.tencent.com/v1/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.cloud.tencent.com/hunyuan",
            false,
            "#0284c7",
        ),
        spec(
            "qianfan",
            "百度千帆 (Qianfan)",
            ProviderCategory::ChinaApi,
            &["QIANFAN_API_KEY", "QIANFAN_BEARER_TOKEN"],
            &["bce-v3/"],
            Some("https://qianfan.baidubce.com/v2"),
            None,
            Some("https://qianfan.baidubce.com/v2/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.bce.baidu.com/qianfan/",
            false,
            "#2563eb",
        ),
        spec(
            "yi",
            "零一万物 (01.AI / Yi)",
            ProviderCategory::ChinaApi,
            &["YI_API_KEY", "LINGYIWANWU_API_KEY"],
            &[],
            Some("https://api.lingyiwanwu.com/v1"),
            None,
            Some("https://api.lingyiwanwu.com/v1/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://platform.lingyiwanwu.com/",
            false,
            "#0d9488",
        ),
        spec(
            "stepfun",
            "阶跃星辰 (StepFun)",
            ProviderCategory::ChinaApi,
            &["STEPFUN_API_KEY", "STEP_API_KEY"],
            &[],
            Some("https://api.stepfun.com/v1"),
            None,
            Some("https://api.stepfun.com/v1/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://platform.stepfun.com/",
            false,
            "#8b5cf6",
        ),
        spec(
            "baichuan",
            "百川智能 (Baichuan)",
            ProviderCategory::ChinaApi,
            &["BAICHUAN_API_KEY"],
            &[],
            Some("https://api.baichuan-ai.com/v1"),
            None,
            Some("https://api.baichuan-ai.com/v1/models"),
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://platform.baichuan-ai.com/",
            false,
            "#f97316",
        ),
        spec(
            "spark",
            "讯飞星火 (Spark)",
            ProviderCategory::ChinaApi,
            &["SPARK_API_KEY", "XFYUN_API_KEY"],
            &[],
            Some("https://spark-api-open.xf-yun.com/v1"),
            None,
            None,
            "CNY",
            QuotaTier::Tier2RateLimitHeader,
            "https://console.xfyun.cn/",
            false,
            "#0369a1",
        ),
        // ================= Aggregators & Relays =================
        spec(
            "openrouter",
            "OpenRouter",
            ProviderCategory::AggregatorRelay,
            &["OPENROUTER_API_KEY"],
            &["sk-or-v1-"],
            Some("https://openrouter.ai/api/v1"),
            Some("https://openrouter.ai/api/v1/credits"),
            Some("https://openrouter.ai/api/v1/models"),
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://openrouter.ai/credits",
            false,
            "#7c3aed",
        ),
        spec(
            "oneapi_relay",
            "OneAPI / NewAPI 兼容中转站",
            ProviderCategory::AggregatorRelay,
            &["ONEAPI_API_KEY", "NEWAPI_API_KEY", "OPENAI_RELAY_KEY"],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://github.com/QuantumNous/new-api",
            true,
            "#06b6d4",
        ),
        spec(
            "aihubmix",
            "AiHubMix",
            ProviderCategory::AggregatorRelay,
            &["AIHUBMIX_API_KEY"],
            &[],
            Some("https://aihubmix.com/v1"),
            Some("https://aihubmix.com/v1/dashboard/billing/subscription"),
            Some("https://aihubmix.com/v1/models"),
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://aihubmix.com/",
            true,
            "#14b8a6",
        ),
        spec(
            "ai302",
            "302.AI",
            ProviderCategory::AggregatorRelay,
            &["AI302_API_KEY", "API_302_KEY"],
            &[],
            Some("https://api.302.ai/v1"),
            Some("https://api.302.ai/dashboard/billing/subscription"),
            Some("https://api.302.ai/v1/models"),
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://302.ai/",
            true,
            "#8b5cf6",
        ),
        spec(
            "litellm",
            "LiteLLM Proxy",
            ProviderCategory::AggregatorRelay,
            &["LITELLM_API_KEY", "LITELLM_MASTER_KEY"],
            &[],
            Some("http://localhost:4000/v1"),
            None,
            Some("http://localhost:4000/v1/models"),
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://docs.litellm.ai/",
            true,
            "#10b981",
        ),
        // ================= AI Coding Tools & IDEs =================
        spec(
            "claude_code",
            "Claude Code",
            ProviderCategory::CodingTool,
            &[],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier3LocalLog,
            "https://claude.ai/settings/usage",
            false,
            "#d97757",
        ),
        spec(
            "codex_cli",
            "OpenAI Codex CLI",
            ProviderCategory::CodingTool,
            &[],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier3LocalLog,
            "https://chatgpt.com/codex/settings/usage",
            false,
            "#10a37f",
        ),
        spec(
            "gemini_cli",
            "Gemini CLI",
            ProviderCategory::CodingTool,
            &[],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier3LocalLog,
            "https://aistudio.google.com/",
            false,
            "#4285f4",
        ),
        spec(
            "github_copilot",
            "GitHub Copilot",
            ProviderCategory::CodingTool,
            &["GITHUB_COPILOT_TOKEN"],
            &["ghu_", "gho_"],
            Some("https://api.github.com"),
            Some("https://api.github.com/copilot_internal/user"),
            None,
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://github.com/settings/copilot",
            false,
            "#24292f",
        ),
        spec(
            "cursor",
            "Cursor",
            ProviderCategory::CodingTool,
            &[],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier3LocalLog,
            "https://www.cursor.com/settings",
            false,
            "#000000",
        ),
        spec(
            "windsurf",
            "Windsurf (Codeium)",
            ProviderCategory::CodingTool,
            &[],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier3LocalLog,
            "https://codeium.com/profile",
            false,
            "#09b6a2",
        ),
        spec(
            "opencode",
            "OpenCode / Cline / Continue",
            ProviderCategory::CodingTool,
            &[],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier3LocalLog,
            "https://opencode.ai/",
            false,
            "#64748b",
        ),
        spec(
            "pi_agent",
            "Pi Agent",
            ProviderCategory::CodingTool,
            &[],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier3LocalLog,
            "https://github.com/gemron/Termexo",
            false,
            "#8b5cf6",
        ),
        spec(
            "antigravity",
            "Antigravity (agy)",
            ProviderCategory::CodingTool,
            &["ANTIGRAVITY_API_KEY", "AGY_API_KEY"],
            &[],
            None,
            None,
            None,
            "%",
            QuotaTier::Tier1OfficialApi,
            "https://antigravity.google/",
            false,
            "#06b6d4",
        ),
        // ================= Cloud & Local Engines =================
        spec(
            "azure_openai",
            "Azure OpenAI",
            ProviderCategory::CloudPlatform,
            &["AZURE_OPENAI_API_KEY"],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier2RateLimitHeader,
            "https://portal.azure.com/",
            false,
            "#0078d4",
        ),
        spec(
            "aws_bedrock",
            "AWS Bedrock",
            ProviderCategory::CloudPlatform,
            &["AWS_BEDROCK_API_KEY", "BEDROCK_API_KEY"],
            &[],
            None,
            None,
            None,
            "USD",
            QuotaTier::Tier4CustomOrManual,
            "https://console.aws.amazon.com/bedrock/",
            false,
            "#ff9900",
        ),
        spec(
            "ollama",
            "Ollama (本地模型)",
            ProviderCategory::LocalEngine,
            &["OLLAMA_HOST"],
            &[],
            Some("http://127.0.0.1:11434"),
            Some("http://127.0.0.1:11434/api/tags"),
            Some("http://127.0.0.1:11434/api/tags"),
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://ollama.com/",
            false,
            "#18181b",
        ),
        spec(
            "lmstudio",
            "LM Studio (本地模型)",
            ProviderCategory::LocalEngine,
            &["LMSTUDIO_HOST"],
            &[],
            Some("http://127.0.0.1:1234/v1"),
            Some("http://127.0.0.1:1234/v1/models"),
            Some("http://127.0.0.1:1234/v1/models"),
            "USD",
            QuotaTier::Tier1OfficialApi,
            "https://lmstudio.ai/",
            false,
            "#4f46e5",
        ),
    ]
}

#[allow(clippy::too_many_arguments)]
fn spec(
    id: &str,
    name: &str,
    category: ProviderCategory,
    env_vars: &[&str],
    key_prefixes: &[&str],
    default_base_url: Option<&str>,
    balance_endpoint: Option<&str>,
    models_endpoint: Option<&str>,
    default_currency: &str,
    quota_tier: QuotaTier,
    docs_url: &str,
    supports_oneapi_fallback: bool,
    badge_color: &str,
) -> ProviderSpec {
    ProviderSpec {
        id: id.to_string(),
        name: name.to_string(),
        category,
        env_vars: env_vars.iter().map(|s| s.to_string()).collect(),
        key_prefixes: key_prefixes.iter().map(|s| s.to_string()).collect(),
        default_base_url: default_base_url.map(|s| s.to_string()),
        balance_endpoint: balance_endpoint.map(|s| s.to_string()),
        models_endpoint: models_endpoint.map(|s| s.to_string()),
        default_currency: default_currency.to_string(),
        quota_tier,
        docs_url: docs_url.to_string(),
        supports_oneapi_fallback,
        badge_color: badge_color.to_string(),
    }
}

pub fn find_provider(provider_id: &str) -> Option<ProviderSpec> {
    builtin_providers().into_iter().find(|p| p.id == provider_id)
}

/// Infer provider from an env var name, optional base URL, and API key prefix.
pub fn infer_provider(
    env_var: Option<&str>,
    base_url: Option<&str>,
    token: Option<&str>,
) -> Option<ProviderSpec> {
    let providers = builtin_providers();

    // 1. Exact env var match first (most authoritative)
    if let Some(ev) = env_var {
        let upper = ev.to_uppercase();
        if let Some(p) = providers
            .iter()
            .find(|p| p.env_vars.iter().any(|v| v.eq_ignore_ascii_case(&upper)))
        {
            // If OPENAI_API_KEY is paired with a non-OpenAI base_url, classify as relay or matched host
            if p.id == "openai" {
                if let Some(url) = base_url {
                    if let Some(host_match) = match_by_base_url(&providers, url) {
                        return Some(host_match);
                    }
                    if !url.contains("api.openai.com") && !url.is_empty() {
                        return find_provider("oneapi_relay");
                    }
                }
            }
            return Some(p.clone());
        }
    }

    // 2. Match by base_url host
    if let Some(url) = base_url {
        if let Some(p) = match_by_base_url(&providers, url) {
            return Some(p);
        }
    }

    // 3. Match by distinctive key prefix
    if let Some(tok) = token {
        for p in &providers {
            if p.key_prefixes.iter().any(|pref| !pref.is_empty() && tok.starts_with(pref)) {
                return Some(p.clone());
            }
        }
    }

    // 4. Fallback: custom base URL with sk- key -> OneAPI/NewAPI compatible relay
    if let (Some(url), Some(tok)) = (base_url, token) {
        if !url.is_empty() && tok.starts_with("sk-") {
            return find_provider("oneapi_relay");
        }
    }

    None
}

fn match_by_base_url(providers: &[ProviderSpec], url: &str) -> Option<ProviderSpec> {
    let lower = url.to_lowercase();
    let host_hints: &[(&str, &str)] = &[
        ("deepseek.com", "deepseek"),
        ("moonshot.cn", "moonshot"),
        ("siliconflow.cn", "siliconflow"),
        ("openrouter.ai", "openrouter"),
        ("bigmodel.cn", "zhipu"),
        ("dashscope.aliyuncs.com", "dashscope"),
        ("volces.com", "volcengine_ark"),
        ("minimax.chat", "minimax"),
        ("minimaxi.com", "minimax"),
        ("hunyuan.cloud.tencent.com", "hunyuan"),
        ("qianfan.baidubce.com", "qianfan"),
        ("lingyiwanwu.com", "yi"),
        ("stepfun.com", "stepfun"),
        ("baichuan-ai.com", "baichuan"),
        ("xf-yun.com", "spark"),
        ("anthropic.com", "anthropic"),
        ("generativelanguage.googleapis.com", "gemini"),
        ("api.x.ai", "xai"),
        ("api.groq.com", "groq"),
        ("api.mistral.ai", "mistral"),
        ("api.cohere.com", "cohere"),
        ("api.perplexity.ai", "perplexity"),
        ("api.together.xyz", "together"),
        ("api.fireworks.ai", "fireworks"),
        ("aihubmix.com", "aihubmix"),
        ("302.ai", "ai302"),
        ("api.openai.com", "openai"),
        ("openai.azure.com", "azure_openai"),
        ("11434", "ollama"),
        ("1234", "lmstudio"),
    ];

    for (needle, pid) in host_hints {
        if lower.contains(needle) {
            return providers.iter().find(|p| p.id == *pid).cloned();
        }
    }
    None
}

/// Offline token pricing estimator (USD per 1M tokens: input, output, cache_read)
pub fn estimate_token_cost_usd(
    model: &str,
    input_tokens: u64,
    output_tokens: u64,
    cache_read_tokens: u64,
) -> f64 {
    let m = model.to_lowercase();
    let (in_rate, out_rate, cache_rate) = if m.contains("opus") {
        (15.0, 75.0, 1.5)
    } else if m.contains("sonnet") {
        (3.0, 15.0, 0.3)
    } else if m.contains("haiku") {
        (0.8, 4.0, 0.08)
    } else if m.contains("o3") || m.contains("gpt-5") {
        (2.0, 8.0, 0.5)
    } else if m.contains("gpt-4o-mini") || m.contains("o4-mini") {
        (0.15, 0.6, 0.075)
    } else if m.contains("gpt-4o") {
        (2.5, 10.0, 1.25)
    } else if m.contains("gemini-2.5-pro") || m.contains("gemini-pro") {
        (1.25, 10.0, 0.31)
    } else if m.contains("gemini") {
        (0.15, 0.6, 0.03)
    } else if m.contains("deepseek-reasoner") || m.contains("r1") {
        (0.55, 2.19, 0.14)
    } else if m.contains("deepseek") {
        (0.27, 1.10, 0.07)
    } else {
        (1.0, 4.0, 0.2)
    };

    (input_tokens as f64 / 1_000_000.0) * in_rate
        + (output_tokens as f64 / 1_000_000.0) * out_rate
        + (cache_read_tokens as f64 / 1_000_000.0) * cache_rate
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_major_global_and_chinese_providers() {
        assert_eq!(
            infer_provider(Some("DEEPSEEK_API_KEY"), None, Some("sk-1234567890")).unwrap().id,
            "deepseek"
        );
        assert_eq!(
            infer_provider(None, None, Some("sk-or-v1-abcdef123456")).unwrap().id,
            "openrouter"
        );
        assert_eq!(
            infer_provider(None, None, Some("sk-ant-api03-abcdef")).unwrap().id,
            "anthropic"
        );
        assert_eq!(
            infer_provider(
                Some("OPENAI_API_KEY"),
                Some("https://my-newapi.example.com/v1"),
                Some("sk-customrelaykey")
            )
            .unwrap()
            .id,
            "oneapi_relay"
        );
    }

    #[test]
    fn registry_has_broad_market_coverage() {
        let list = builtin_providers();
        assert!(list.len() >= 38);
    }
}
