from app.config import Deployment, RuntimeConfig
import pytest

from app.model_catalog import models_for, pricing_for, validate_model


def test_gpt_5_6_terra_is_available_for_openai_and_azure():
    config = RuntimeConfig(
        azure_models=[Deployment(model="gpt-5.6-terra", deployment="azure-terra")]
    )

    openai_model = next(
        model for model in models_for("openai", config) if model["id"] == "gpt-5.6-terra"
    )
    assert openai_model == {
        "id": "gpt-5.6-terra",
        "model": "gpt-5.6-terra",
        "label": "GPT-5.6 Terra",
        "efforts": ["none", "low", "medium", "high", "xhigh", "max"],
        "max_input_tokens": 922_000,
    }

    azure_model = validate_model("azure_openai", "azure-terra", "max", config)
    assert azure_model["model"] == "gpt-5.6-terra"


@pytest.mark.parametrize("model", ["gpt-6-sol", "gpt-6-luna"])
def test_gpt_6_models_are_available_with_all_supported_efforts(model):
    config = RuntimeConfig()
    capability = validate_model("openai", model, "none", config)
    assert capability == {
        "id": model,
        "model": model,
        "label": "GPT-6 " + model.rsplit("-", 1)[1].title(),
        "efforts": ["none", "low", "medium", "high", "xhigh", "max"],
        "max_input_tokens": 922_000,
    }
    validate_model("openai", model, "max", config)
    with pytest.raises(ValueError):
        validate_model("openai", model, "minimal", config)


def test_azure_gpt_6_requires_deployment_registration():
    config = RuntimeConfig()
    assert models_for("azure_openai", config) == []
    with pytest.raises(ValueError):
        validate_model("azure_openai", "azure-sol", "medium", config)

    config.azure_models = [
        Deployment(model="gpt-5.6-luna", deployment="azure-old-luna"),
        Deployment(model="gpt-6-sol", deployment="azure-sol"),
        Deployment(model="gpt-6-luna", deployment="azure-luna"),
    ]
    assert [item["id"] for item in models_for("azure_openai", config)] == [
        "azure-old-luna", "azure-sol", "azure-luna"
    ]
    assert validate_model("azure_openai", "azure-sol", "none", config)["model"] == "gpt-6-sol"
    assert validate_model("azure_openai", "azure-luna", "max", config)["model"] == "gpt-6-luna"
    assert pricing_for("azure_openai", "azure-luna", config)[0] == "gpt-6-luna"


@pytest.mark.parametrize("provider,selection", [("openai", "gpt-6.1-sol"), ("azure_openai", "azure-sol-61")])
def test_gpt_6_1_sol_supports_reasoning_and_deployment_pricing(provider, selection):
    config = RuntimeConfig(azure_models=[Deployment(id="azure-sol-61", model="gpt-6.1-sol", deployment="sol-61-actual")])
    capability = validate_model(provider, selection, "medium", config)
    assert capability["label"] == "GPT-6.1 Sol"
    assert capability["efforts"] == ["low", "medium", "high", "xhigh", "max"]
    for effort in capability["efforts"]:
        validate_model(provider, selection, effort, config)
    for effort in ["none", "minimal"]:
        with pytest.raises(ValueError):
            validate_model(provider, selection, effort, config)
    assert pricing_for(provider, selection, config) == (
        "gpt-6.1-sol", {"input": 2.0, "cached_input": 0.1, "cache_write": 2.5, "output": 10.0}
    )


@pytest.mark.parametrize("provider", ["openai", "azure_openai"])
@pytest.mark.parametrize(
    "model,label,efforts,pricing",
    [
        ("gpt-6.2-astra", "GPT-6.2 Astra", ["low", "medium", "high", "xhigh", "max"],
         {"input": 8.0, "cached_input": 0.4, "cache_write": 10.0, "output": 40.0}),
        ("gpt-6.2-sol", "GPT-6.2 Sol", ["low", "medium", "high", "xhigh", "max"],
         {"input": 2.0, "cached_input": 0.1, "cache_write": 2.5, "output": 10.0}),
        ("gpt-6.1-terra", "GPT-6.1 Terra", ["none", "low", "medium", "high", "xhigh", "max"],
         {"input": 1.0, "cached_input": 0.05, "cache_write": 1.25, "output": 5.0}),
    ],
)
def test_latest_gpt_models_support_reasoning_and_deployment_pricing(provider, model, label, efforts, pricing):
    config = RuntimeConfig(azure_models=[Deployment(id="azure-latest", model=model, deployment="latest-actual")])
    selection = model if provider == "openai" else "azure-latest"
    capability = validate_model(provider, selection, efforts[0], config)
    assert capability["label"] == label
    assert capability["efforts"] == efforts
    for effort in efforts:
        validate_model(provider, selection, effort, config)
    for effort in {"none", "minimal"} - set(efforts):
        with pytest.raises(ValueError):
            validate_model(provider, selection, effort, config)
    assert pricing_for(provider, selection, config) == (model, pricing)


def test_every_model_reports_input_limit():
    config = RuntimeConfig()
    assert {m["max_input_tokens"] for m in models_for("openai", config)} == {922_000}
