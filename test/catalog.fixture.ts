// A trimmed copy of the live Gateway catalog (read 2026-12-17), for tests.
export const CATALOG = {
  "object": "list",
  "data": [
    {
      "id": "glm-5.3",
      "object": "model",
      "name": "Glm 5.3",
      "task": "Text Generation",
      "recommended": true,
      "tier": "recommended",
      "order": 3,
      "status": "active",
      "modality": "text",
      "provider": "workers-ai",
      "upstream_model": "glm-5.3",
      "pricing_known": "catalog",
      "streaming": true,
      "sunset": null,
      "capabilities": [
        "text-generation",
        "function-calling",
        "reasoning"
      ],
      "context_length": 1048576,
      "registry_url": null,
      "pricing": {
        "currency": "USD",
        "unit": "million_tokens",
        "input": 1.4,
        "output": 4.4,
        "basis": "standard"
      },
      "model_name": "Glm 5.3",
      "model_group": "zhipuai/glm-5.3"
    },
    {
      "id": "bge-m3",
      "object": "model",
      "name": "BGE M3",
      "task": "Text Embeddings",
      "recommended": false,
      "tier": "advanced",
      "order": 11,
      "status": "active",
      "modality": "text",
      "provider": "workers-ai",
      "upstream_model": "bge-m3",
      "pricing_known": "catalog",
      "streaming": false,
      "sunset": null,
      "capabilities": [
        "text-embedding"
      ],
      "context_length": null,
      "registry_url": null,
      "pricing": {
        "currency": "USD",
        "unit": "million_tokens",
        "input": 0.0118,
        "output": 0,
        "basis": "standard"
      },
      "model_name": "BGE M3",
      "model_group": "baai/bge-m3"
    },
    {
      "id": "deepseek-v4.1-flash-1214",
      "object": "model",
      "name": "DeepSeek V4.1 Flash 1214",
      "task": "Text Generation",
      "recommended": true,
      "tier": "recommended",
      "order": 1,
      "status": "active",
      "modality": "text",
      "provider": "workers-ai",
      "upstream_model": "deepseek-v4.1-flash-1214",
      "pricing_known": "catalog",
      "streaming": true,
      "sunset": null,
      "capabilities": [
        "text-generation",
        "function-calling",
        "reasoning",
        "vision"
      ],
      "context_length": 1048576,
      "registry_url": null,
      "pricing": {
        "currency": "USD",
        "unit": "million_tokens",
        "input": 0.3,
        "output": 1.2,
        "basis": "standard"
      },
      "model_name": "DeepSeek V4.1 Flash 1214",
      "model_group": "deepseek/deepseek-v4.1-flash-1214"
    },
    {
      "id": "gemma-4-26b-a4b-it",
      "object": "model",
      "name": "Gemma 4 26B A4B IT",
      "task": "Text Generation",
      "recommended": true,
      "tier": "recommended",
      "order": 4,
      "status": "active",
      "modality": "text",
      "provider": "workers-ai",
      "upstream_model": "gemma-4-26b-a4b-it",
      "pricing_known": "catalog",
      "streaming": true,
      "sunset": null,
      "capabilities": [
        "text-generation",
        "function-calling",
        "reasoning",
        "vision"
      ],
      "context_length": 256000,
      "registry_url": null,
      "pricing": {
        "currency": "USD",
        "unit": "million_tokens",
        "input": 0.1,
        "output": 0.3,
        "basis": "standard"
      },
      "model_name": "Gemma 4 26B A4B IT",
      "model_group": "google/gemma-4-26b-a4b-it"
    },
    {
      "id": "whisper-large-v3-turbo",
      "object": "model",
      "name": "Whisper Large v3 Turbo",
      "task": "Automatic Speech Recognition",
      "recommended": true,
      "tier": "recommended",
      "order": 7,
      "status": "active",
      "modality": "text",
      "provider": "workers-ai",
      "upstream_model": "whisper-large-v3-turbo",
      "pricing_known": "catalog",
      "streaming": false,
      "sunset": null,
      "capabilities": [
        "automatic-speech-recognition"
      ],
      "context_length": null,
      "registry_url": null,
      "model_name": "Whisper Large v3 Turbo",
      "model_group": "openai/whisper-large-v3-turbo"
    },
    {
      "id": "qwen3-vl-235b-a22b-instruct",
      "object": "model",
      "name": "Qwen3 VL 235B A22B Instruct",
      "task": "Text Generation",
      "recommended": false,
      "tier": "advanced",
      "order": 52,
      "status": "active",
      "modality": "text",
      "provider": "bedrock-mantle",
      "upstream_model": "qwen3-vl-235b-a22b-instruct",
      "pricing_known": "catalog",
      "streaming": true,
      "sunset": null,
      "capabilities": [
        "text-generation",
        "vision",
        "function-calling"
      ],
      "context_length": 262144,
      "registry_url": null,
      "pricing": {
        "currency": "USD",
        "unit": "million_tokens",
        "input": 0.53,
        "output": 2.66,
        "basis": "standard"
      },
      "model_name": "Qwen3 VL 235B A22B Instruct"
    }
  ]
} as const;
