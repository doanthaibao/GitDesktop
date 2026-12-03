//! Comparing two points of one pull or merge request: GitLab's stored versions, and
//! the diff from one commit of the request to another on GitHub and GitLab.

use serde::Serialize;

use crate::error::{AppError, AppResult};
use crate::forge::detect_non_github;
use crate::forge::model::Provider;
use crate::forge::pr_content::{full_sha, github_compare_path, GH_DIFF_ACCEPT};
use crate::github::runner::{run_gh, GH_NETWORK_TIMEOUT};
use crate::github::{gh_lens_slug, lens_remote};

/// One comparable point in a merge request's history.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrVersion {
    /// 1 at the oldest, the number GitLab prints as "version N".
    pub index: u32,
    pub head_sha: String,
    /// The target-branch commit the version was diffed against, when GitLab names one.
    pub base_sha: Option<String>,
    /// ISO-8601, as the forge sent it; "" when it sent none.
    pub created_at: String,
}

/// The stored versions of a merge request, newest first. GitLab-only: GitHub and
/// Bitbucket keep no per-push record, so they answer an empty list and the caller
/// compares against the request's own commits instead.
#[tauri::command]
pub async fn forge_pr_versions(
    repo_path: String,
    number: u64,
    lens: Option<String>,
) -> AppResult<Vec<PrVersion>> {
    lens_remote(lens.as_deref())?;
    match detect_non_github(&repo_path).await {
        Some((Provider::GitLab, _)) => {
            Box::pin(crate::forge::gitlab::mr_versions(&repo_path, number)).await
        }
        _ => Ok(Vec::new()),
    }
}

/// The unified diff from `from_sha` to `to_sha`, both full commit shas of the same
/// pull or merge request, capped like `forge_pr_diff`. Equal shas answer an empty
/// diff without a request. GitHub's compare is the three-dot form, which equals the
/// straight diff whenever `from_sha` is an ancestor of `to_sha`, as any earlier
/// commit of the same pull request is.
#[tauri::command]
pub async fn forge_pr_range_diff(
    repo_path: String,
    lens: Option<String>,
    from_sha: String,
    to_sha: String,
) -> AppResult<String> {
    lens_remote(lens.as_deref())?;
    full_sha(&from_sha)?;
    full_sha(&to_sha)?;
    if from_sha.eq_ignore_ascii_case(&to_sha) {
        return Ok(String::new());
    }
    match detect_non_github(&repo_path).await {
        Some((Provider::GitLab, _)) => {
            Box::pin(crate::forge::gitlab::range_diff(
                &repo_path, &from_sha, &to_sha,
            ))
            .await
        }
        Some((Provider::Bitbucket, _)) => Err(AppError::InvalidArgument(
            "comparing two commits of a pull request is not available on Bitbucket".into(),
        )),
        _ => {
            let slug = gh_lens_slug(&repo_path, lens.as_deref()).await?;
            let path = github_compare_path(&slug, &from_sha, &to_sha)?;
            let out = Box::pin(run_gh(
                Some(&repo_path),
                &["api", "-H", GH_DIFF_ACCEPT, &path],
                GH_NETWORK_TIMEOUT,
            ))
            .await?;
            let (text, _) =
                crate::git::diff::truncate_at_char_boundary(out.stdout_lossy(), 2_000_000);
            Ok(text)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_range_refuses_anything_but_full_shas_and_a_bad_lens() {
        let sha = "a".repeat(40);
        for (from, to) in [("main", sha.as_str()), (sha.as_str(), "abc123"), ("", "")] {
            let refused =
                forge_pr_range_diff("/nowhere".into(), None, from.into(), to.into()).await;
            assert!(
                matches!(refused, Err(AppError::InvalidArgument(_))),
                "{from:?}..{to:?}"
            );
        }
        let bad_lens = forge_pr_range_diff(
            "/nowhere".into(),
            Some("../x".into()),
            sha.clone(),
            sha.clone(),
        )
        .await;
        assert!(bad_lens.is_err());
    }

    #[tokio::test]
    async fn equal_shas_answer_an_empty_diff_without_a_request() {
        let sha = "a".repeat(40);
        let same = forge_pr_range_diff("/nowhere".into(), None, sha.clone(), sha.to_uppercase())
            .await
            .expect("no request is made");
        assert_eq!(same, "");
    }

    #[test]
    fn a_version_serializes_to_the_camel_case_wire_shape() {
        let wire = serde_json::to_value(PrVersion {
            index: 2,
            head_sha: "h".into(),
            base_sha: None,
            created_at: "2026-01-01T00:00:00Z".into(),
        })
        .expect("serializes");
        assert_eq!(wire["index"], 2);
        assert_eq!(wire["headSha"], "h");
        assert!(wire["baseSha"].is_null());
        assert_eq!(wire["createdAt"], "2026-01-01T00:00:00Z");
    }
}
