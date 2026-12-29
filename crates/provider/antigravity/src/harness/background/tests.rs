use serde_json::{Value, json};

use super::Observation;

const ROOT: &str = "11111111-2222-4333-8444-555555555555";
const OTHER: &str = "99999999-2222-4333-8444-555555555555";

fn task_frame(
    id: &str,
    tool_name: &str,
    summary: &str,
    description: &str,
    is_daemon: bool,
) -> Value {
    json!({
        "taskSnapshot": {
            "taskId": id,
            "toolName": tool_name,
            "toolSummary": summary,
            "description": description,
            "startTime": "2026-12-28T10:38:10.170684972Z",
            "isDaemon": is_daemon,
        }
    })
}

#[test]
fn tracks_repeated_field_patches_waiting_state_and_fully_idle_clearing() {
    let mut obs = Observation::default();

    // Active run with a daemon shell is NOT waiting.
    let first = obs
        .update(&json!({
            "update": {
                "conversationId": ROOT,
                "status": "CASCADE_RUN_STATUS_RUNNING",
                "backgroundTasksUpdate": {
                    "totalLength": 1,
                    "indices": [0],
                    "backgroundTasks": [task_frame("t-1", "run_command", "Dev server", "npm run dev", true)]
                }
            }
        }))
        .expect("initial daemon task publishes");
    assert_eq!(first["waiting"], false);
    assert_eq!(first["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(first["tasks"][0]["kind"], "shell");
    assert_eq!(first["tasks"][0]["isDaemon"], true);

    // Adding a non-daemon timer while still actively running keeps waiting = false.
    let second = obs
        .update(&json!({
            "update": {
                "conversationId": ROOT,
                "status": "CASCADE_RUN_STATUS_RUNNING",
                "backgroundTasksUpdate": {
                    "totalLength": 2,
                    "indices": [1],
                    "backgroundTasks": [task_frame("t-2", "schedule", "60m check", "Timer: 3600s", false)]
                }
            }
        }))
        .expect("second task publishes");
    assert_eq!(second["waiting"], false);
    assert_eq!(second["tasks"].as_array().unwrap().len(), 2);
    assert_eq!(second["tasks"][1]["kind"], "schedule");

    // Once Cascade goes IDLE without fullyIdle=true, the non-daemon timer makes waiting = true.
    let waiting = obs
        .update(&json!({
            "update": {
                "conversationId": ROOT,
                "status": "CASCADE_RUN_STATUS_IDLE"
            }
        }))
        .expect("transition to waiting publishes");
    assert_eq!(waiting["waiting"], true);
    assert_eq!(waiting["tasks"].as_array().unwrap().len(), 2);

    // Repeating identical status does not emit duplicate updates.
    assert!(
        obs.update(&json!({
            "update": {
                "conversationId": ROOT,
                "status": "CASCADE_RUN_STATUS_IDLE"
            }
        }))
        .is_none()
    );

    // Non-daemon timer completes: totalLength shrinks to 1 with only the daemon left -> waiting = false.
    let daemon_only = obs
        .update(&json!({
            "update": {
                "conversationId": ROOT,
                "status": "CASCADE_RUN_STATUS_IDLE",
                "backgroundTasksUpdate": {
                    "totalLength": 1,
                    "indices": [0],
                    "backgroundTasks": [task_frame("t-1", "run_command", "Dev server", "npm run dev", true)]
                }
            }
        }))
        .expect("shrink publishes");
    assert_eq!(daemon_only["waiting"], false);
    assert_eq!(daemon_only["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(daemon_only["tasks"][0]["id"], "t-1");

    // fullyIdle clears all background tasks to Null.
    let cleared = obs
        .update(&json!({
            "update": {
                "conversationId": ROOT,
                "status": "CASCADE_RUN_STATUS_IDLE",
                "fullyIdle": true,
                "backgroundTasksUpdate": {}
            }
        }))
        .expect("clear publishes");
    assert!(cleared.is_null());
}

#[test]
fn ignores_foreign_conversations_sanitizes_fields_and_clears_on_disconnect() {
    let mut obs = Observation::default();
    let published = obs
        .update(&json!({
            "update": {
                "conversationId": ROOT,
                "status": "CASCADE_RUN_STATUS_IDLE",
                "backgroundTasksUpdate": {
                    "totalLength": 1,
                    "indices": [0],
                    "backgroundTasks": [{
                        "taskSnapshot": {
                            "taskId": "task-1",
                            "toolName": "schedule",
                            "toolSummary": "Check\nstatus\tnow",
                            "description": "Check\nstatus\tnow",
                            "startTime": "not-a-timestamp"
                        }
                    }]
                }
            }
        }))
        .expect("task publishes");
    assert_eq!(published["waiting"], true);
    assert_eq!(published["tasks"][0]["summary"], "Check status now");
    assert!(published["tasks"][0].get("description").is_none());
    assert!(published["tasks"][0].get("startedAt").is_none());

    // Foreign conversation update is ignored.
    assert!(
        obs.update(&json!({
            "update": {
                "conversationId": OTHER,
                "status": "CASCADE_RUN_STATUS_IDLE",
                "fullyIdle": true
            }
        }))
        .is_none()
    );

    // Disconnect clears active tasks once.
    assert_eq!(obs.clear(), Some(Value::Null));
    assert_eq!(obs.clear(), None);
}
