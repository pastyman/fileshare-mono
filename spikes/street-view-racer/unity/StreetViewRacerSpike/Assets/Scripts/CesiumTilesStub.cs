using UnityEngine;

/// <summary>
/// Optional hook for Cesium for Unity + Google Photorealistic 3D Tiles.
///
/// HARD RULES:
/// - Stream only (no offline cache/redistribution of Google tiles).
/// - Do not derive collision/layout from streamed tiles — drive on the baked OSM ribbon.
/// - Never commit a real API key; read from environment / player prefs placeholder.
///
/// This stub does not require the Cesium package at compile time. When you add
/// Cesium for Unity, replace the TODO body with a Cesium3DTileset pointed at the
/// Photorealistic 3D Tiles endpoint and show attribution on screen.
/// </summary>
public class CesiumTilesStub : MonoBehaviour
{
    public const string EnvGoogleMapsApiKey = "GOOGLE_MAPS_API_KEY";
    public const string EnvCesiumIonToken = "CESIUM_ION_ACCESS_TOKEN";

    [Tooltip("If false, stub stays dormant (default for offline / no-key runs).")]
    public bool enableStreamingOverlay = false;

    [TextArea]
    public string attributionPlaceholder =
        "Imagery: Google Photorealistic 3D Tiles (streamed) · Drive mesh: © OpenStreetMap";

    void Start()
    {
        if (!enableStreamingOverlay)
        {
            Debug.Log("[CesiumTilesStub] Overlay disabled. Baked OSM ribbon only.");
            return;
        }

        var googleKey = System.Environment.GetEnvironmentVariable(EnvGoogleMapsApiKey);
        var ionToken = System.Environment.GetEnvironmentVariable(EnvCesiumIonToken);

        if (string.IsNullOrWhiteSpace(googleKey) && string.IsNullOrWhiteSpace(ionToken))
        {
            Debug.LogWarning(
                $"[CesiumTilesStub] enableStreamingOverlay=true but neither " +
                $"{EnvGoogleMapsApiKey} nor {EnvCesiumIonToken} is set. " +
                "Leaving overlay inactive; collision still uses baked OSM mesh.");
            return;
        }

        // TODO: After installing Cesium for Unity:
        // 1. Add CesiumGeoreference + Cesium3DTileset to the scene.
        // 2. Point tileset URL / Ion asset at Photorealistic 3D Tiles (stream only).
        // 3. Inject API key/token from env — never hardcode.
        // 4. Keep MeshCollider on RoadRibbon; do not bake/download Google tiles.
        Debug.Log(
            "[CesiumTilesStub] Credentials detected. Install Cesium for Unity and " +
            "wire Cesium3DTileset here. Show on-screen attribution. Stream only — " +
            "do not download tiles for offline bake.");
    }

    void OnGUI()
    {
        if (!enableStreamingOverlay)
            return;
        GUI.Label(new Rect(12, Screen.height - 36, Screen.width - 24, 24), attributionPlaceholder);
    }
}
