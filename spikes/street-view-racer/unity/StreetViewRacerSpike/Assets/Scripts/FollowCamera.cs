using UnityEngine;

/// <summary>Simple chase camera for the arcade vehicle.</summary>
public class FollowCamera : MonoBehaviour
{
    public Transform target;
    public Vector3 offset = new Vector3(0f, 4.5f, -8f);
    public float followLerp = 6f;
    public float lookLerp = 10f;

    void LateUpdate()
    {
        if (target == null)
            return;

        Vector3 desired = target.TransformPoint(offset);
        transform.position = Vector3.Lerp(transform.position, desired, 1f - Mathf.Exp(-followLerp * Time.deltaTime));

        Quaternion look = Quaternion.LookRotation(target.position + Vector3.up * 1.2f - transform.position, Vector3.up);
        transform.rotation = Quaternion.Slerp(transform.rotation, look, 1f - Mathf.Exp(-lookLerp * Time.deltaTime));
    }
}
