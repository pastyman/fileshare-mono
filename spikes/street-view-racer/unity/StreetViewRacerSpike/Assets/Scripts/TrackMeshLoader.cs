using System;
using System.IO;
using UnityEngine;

/// <summary>
/// Builds a local/baked road ribbon mesh from StreamingAssets/track_mesh.json
/// (produced by pipeline/bake_road_ribbon.py from OSM + DEM). Collision stays local.
/// </summary>
public class TrackMeshLoader : MonoBehaviour
{
    [SerializeField] string fileName = "track_mesh.json";
    [SerializeField] Material roadMaterial;
    [SerializeField] bool addMeshCollider = true;

    public TrackData Loaded { get; private set; }
    public Mesh BuiltMesh { get; private set; }

    void Awake()
    {
        var path = Path.Combine(Application.streamingAssetsPath, fileName);
        if (!File.Exists(path))
        {
            Debug.LogError($"Track mesh not found at {path}. Run pipeline/bake_road_ribbon.py first.");
            return;
        }

        Loaded = JsonUtility.FromJson<TrackData>(File.ReadAllText(path));
        BuiltMesh = BuildMesh(Loaded);
        BuiltMesh.name = "RoadRibbon";

        var mf = gameObject.AddComponent<MeshFilter>();
        mf.sharedMesh = BuiltMesh;
        var mr = gameObject.AddComponent<MeshRenderer>();
        mr.sharedMaterial = roadMaterial != null ? roadMaterial : CreateDefaultMaterial();

        if (addMeshCollider)
        {
            var col = gameObject.AddComponent<MeshCollider>();
            col.sharedMesh = BuiltMesh;
        }

        Debug.Log($"Loaded track '{Loaded.name}' attribution={Loaded.attribution}");
    }

    public Vector3 SpawnPosition =>
        Loaded != null && Loaded.spawn_position != null && Loaded.spawn_position.Length >= 3
            ? new Vector3(Loaded.spawn_position[0], Loaded.spawn_position[1], Loaded.spawn_position[2])
            : Vector3.up;

    public float SpawnYaw => Loaded != null ? Loaded.spawn_yaw_degrees : 0f;

    static Material CreateDefaultMaterial()
    {
        var shader = Shader.Find("Universal Render Pipeline/Lit")
                     ?? Shader.Find("Standard")
                     ?? Shader.Find("Unlit/Color");
        var mat = new Material(shader);
        if (mat.HasProperty("_Color"))
            mat.color = new Color(0.22f, 0.22f, 0.24f);
        if (mat.HasProperty("_BaseColor"))
            mat.SetColor("_BaseColor", new Color(0.22f, 0.22f, 0.24f));
        return mat;
    }

    static Mesh BuildMesh(TrackData data)
    {
        var mesh = new Mesh();
        int vertCount = data.vertex_count > 0 ? data.vertex_count : data.vertices.Length / 3;
        var verts = new Vector3[vertCount];
        for (int i = 0; i < vertCount; i++)
        {
            int o = i * 3;
            verts[i] = new Vector3(data.vertices[o], data.vertices[o + 1], data.vertices[o + 2]);
        }

        mesh.vertices = verts;
        mesh.triangles = data.triangles;
        mesh.RecalculateNormals();
        mesh.RecalculateBounds();
        return mesh;
    }
}

[Serializable]
public class TrackData
{
    public string name;
    public string attribution;
    public int[] osm_way_ids;
    public float[] origin_lonlat;
    public float half_width_m;
    public int vertex_count;
    public int triangle_count;
    public float[] vertices;
    public int[] triangles;
    public float[] centerline;
    public float[] spawn_position;
    public float spawn_yaw_degrees;
    public string notes;
}
