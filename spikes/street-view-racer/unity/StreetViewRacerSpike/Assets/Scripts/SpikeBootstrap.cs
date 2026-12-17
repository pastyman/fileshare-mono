using UnityEngine;

/// <summary>
/// Builds the spike scene at runtime so the project needs no hand-authored .unity YAML:
/// track loader, primitive car, chase camera, ground light.
/// </summary>
public class SpikeBootstrap : MonoBehaviour
{
    [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.AfterSceneLoad)]
    static void Boot()
    {
        if (Object.FindObjectOfType<SpikeBootstrap>() != null)
            return;
        if (Object.FindObjectOfType<TrackMeshLoader>() != null)
            return;

        var root = new GameObject("SpikeBootstrap");
        root.AddComponent<SpikeBootstrap>();
    }

    void Awake()
    {
        // Lighting
        if (RenderSettings.skybox == null)
            RenderSettings.ambientMode = UnityEngine.Rendering.AmbientMode.Flat;
        RenderSettings.ambientLight = new Color(0.55f, 0.58f, 0.62f);

        var lightGo = new GameObject("Sun");
        var light = lightGo.AddComponent<Light>();
        light.type = LightType.Directional;
        light.intensity = 1.1f;
        lightGo.transform.rotation = Quaternion.Euler(50f, -30f, 0f);

        // Track (baked OSM+DEM ribbon)
        var trackGo = new GameObject("RoadRibbon");
        trackGo.AddComponent<TrackMeshLoader>();

        // Vehicle
        var car = GameObject.CreatePrimitive(PrimitiveType.Cube);
        car.name = "ArcadeCar";
        car.transform.localScale = new Vector3(1.6f, 0.6f, 3.2f);
        Object.Destroy(car.GetComponent<BoxCollider>());
        var rb = car.AddComponent<Rigidbody>();
        rb.mass = 900f;
        rb.interpolation = RigidbodyInterpolation.Interpolate;
        rb.collisionDetectionMode = CollisionDetectionMode.Continuous;
        var bodyCol = car.AddComponent<BoxCollider>();
        bodyCol.size = Vector3.one;
        car.AddComponent<ArcadeVehicle>();

        // Camera
        var cam = Camera.main;
        if (cam == null)
        {
            var camGo = new GameObject("Main Camera");
            cam = camGo.AddComponent<Camera>();
            camGo.tag = "MainCamera";
            camGo.AddComponent<AudioListener>();
        }
        var follow = cam.gameObject.GetComponent<FollowCamera>();
        if (follow == null)
            follow = cam.gameObject.AddComponent<FollowCamera>();
        follow.target = car.transform;

        // HUD hint
        var hud = new GameObject("HudHint");
        hud.AddComponent<SpikeHud>();
    }
}

public class SpikeHud : MonoBehaviour
{
    void OnGUI()
    {
        const int w = 420;
        GUI.Box(new Rect(12, 12, w, 78), "");
        GUI.Label(new Rect(24, 20, w - 24, 60),
            "Street View Racer spike — OSM+DEM baked ribbon\n" +
            "Drive: WASD / arrows · Brake: Space · Restart: R\n" +
            "No Google Street View bake. Optional Cesium tiles: see CesiumTilesStub.");
    }
}
