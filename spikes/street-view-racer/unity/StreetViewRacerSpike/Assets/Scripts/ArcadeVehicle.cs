using UnityEngine;

/// <summary>
/// Minimal arcade car: throttle / brake / steer on a Rigidbody.
/// Designed for the baked OSM road ribbon collider — not a sim tire model.
/// </summary>
[RequireComponent(typeof(Rigidbody))]
public class ArcadeVehicle : MonoBehaviour
{
    [Header("Drive")]
    public float motorForce = 1800f;
    public float brakeForce = 3500f;
    public float maxSteerAngle = 28f;
    public float steerSpeed = 4f;
    public float downforce = 40f;
    public float maxSpeed = 28f; // m/s ≈ 100 km/h

    [Header("Grounding")]
    public LayerMask groundMask = ~0;
    public float groundCheckDistance = 1.2f;

    Rigidbody _rb;
    float _steer;
    TrackMeshLoader _track;
    Vector3 _spawnPos;
    Quaternion _spawnRot;
    bool _hasSpawn;

    void Awake()
    {
        _rb = GetComponent<Rigidbody>();
        _rb.centerOfMass = new Vector3(0f, -0.4f, 0f);
        _track = FindObjectOfType<TrackMeshLoader>();
    }

    void Start()
    {
        CaptureSpawn();
        ResetToSpawn();
    }

    void CaptureSpawn()
    {
        if (_track != null && _track.Loaded != null)
        {
            _spawnPos = _track.SpawnPosition;
            _spawnRot = Quaternion.Euler(0f, _track.SpawnYaw, 0f);
            _hasSpawn = true;
        }
        else
        {
            _spawnPos = transform.position;
            _spawnRot = transform.rotation;
            _hasSpawn = true;
        }
    }

    public void ResetToSpawn()
    {
        if (!_hasSpawn)
            CaptureSpawn();
        _rb.velocity = Vector3.zero;
        _rb.angularVelocity = Vector3.zero;
        transform.SetPositionAndRotation(_spawnPos, _spawnRot);
        _steer = 0f;
    }

    void Update()
    {
        if (Input.GetKeyDown(KeyCode.R))
            ResetToSpawn();
    }

    void FixedUpdate()
    {
        float throttle = Input.GetAxis("Vertical"); // W/S or Up/Down
        float steerInput = Input.GetAxis("Horizontal"); // A/D or Left/Right
        bool braking = Input.GetKey(KeyCode.Space) || throttle < -0.05f && Vector3.Dot(_rb.velocity, transform.forward) > 1f;

        _steer = Mathf.MoveTowards(_steer, steerInput * maxSteerAngle, steerSpeed * maxSteerAngle * Time.fixedDeltaTime);

        bool grounded = Physics.Raycast(transform.position + Vector3.up * 0.2f, Vector3.down, groundCheckDistance, groundMask);

        if (grounded)
        {
            float speed = Vector3.Dot(_rb.velocity, transform.forward);
            if (Mathf.Abs(speed) < maxSpeed)
                _rb.AddForce(transform.forward * (throttle * motorForce));

            if (braking)
                _rb.AddForce(-_rb.velocity.normalized * brakeForce * 0.02f, ForceMode.Acceleration);

            // Arcade lateral grip: kill sideways slide
            Vector3 lateral = Vector3.Project(_rb.velocity, transform.right);
            _rb.AddForce(-lateral * 8f, ForceMode.Acceleration);

            _rb.AddForce(-transform.up * downforce * _rb.velocity.magnitude);

            // Yaw from steer scaled by speed
            float yaw = _steer * Mathf.Clamp01(Mathf.Abs(speed) / 8f);
            _rb.MoveRotation(_rb.rotation * Quaternion.Euler(0f, yaw * Time.fixedDeltaTime * 2.2f, 0f));
        }
    }

    void OnDrawGizmosSelected()
    {
        Gizmos.color = Color.yellow;
        Gizmos.DrawLine(transform.position + Vector3.up * 0.2f, transform.position + Vector3.up * 0.2f + Vector3.down * groundCheckDistance);
    }
}
