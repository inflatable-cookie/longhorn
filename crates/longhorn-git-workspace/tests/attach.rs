//! Attach reading over explicit expected facts, through the public API: ready,
//! a switch offer, a dirty wrong branch, a wrong remote, a plain folder,
//! detached checkouts and remote comparison.

mod support;

use std::fs;

use longhorn_git_workspace::{AttachReading, remote_for_display, remote_identity, remotes_match};
use support::{Fixture, checked, handle};

const EXPECTED_BRANCH: &str = "client/tom";

#[test]
fn a_checkout_on_the_expected_branch_is_ready() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);
    checked(
        &fixture.root,
        &fixture.config,
        &["switch", "-c", EXPECTED_BRANCH],
    );
    let expected_remote = fixture.remote.to_str().expect("a fixture path");

    let reading = git.read_attach(&fixture.root, EXPECTED_BRANCH, expected_remote);

    let AttachReading::Ready { root } = reading else {
        panic!("expected a ready reading, got {reading:?}");
    };
    assert_eq!(
        root,
        fixture
            .root
            .canonicalize()
            .expect("the canonical root")
            .to_string_lossy()
    );
}

#[test]
fn a_clean_wrong_branch_offers_a_switch_that_creates_the_expected_branch() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);

    let reading = git.read_attach(
        &fixture.root,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    let AttachReading::SwitchOffered {
        current_branch,
        create_from_integration_base,
        ..
    } = reading
    else {
        panic!("expected a switch offer, got {reading:?}");
    };
    assert_eq!(current_branch, "main");
    assert!(create_from_integration_base);
}

#[test]
fn an_observed_expected_branch_needs_no_creation() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);
    checked(&fixture.root, &fixture.config, &["branch", EXPECTED_BRANCH]);

    let reading = git.read_attach(
        &fixture.root,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    let AttachReading::SwitchOffered {
        create_from_integration_base,
        ..
    } = reading
    else {
        panic!("expected a switch offer, got {reading:?}");
    };
    assert!(!create_from_integration_base);
}

#[test]
fn untracked_content_is_in_progress_work_not_dirt() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);
    fs::write(fixture.root.join("content/notes/draft.md"), "draft\n").expect("a draft");

    let reading = git.read_attach(
        &fixture.root,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    assert!(
        matches!(reading, AttachReading::SwitchOffered { .. }),
        "untracked content must still offer a switch, got {reading:?}"
    );
}

#[test]
fn a_dirty_wrong_branch_is_refused_without_mutation() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);
    fs::write(fixture.root.join("content.md"), "edited\n").expect("edited content");

    let reading = git.read_attach(
        &fixture.root,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    let AttachReading::WrongBranchDirty {
        current_branch,
        detached,
        ..
    } = reading
    else {
        panic!("expected a dirty refusal, got {reading:?}");
    };
    assert_eq!(current_branch, "main");
    assert!(!detached);
    assert_eq!(
        checked(
            &fixture.root,
            &fixture.config,
            &["symbolic-ref", "--short", "HEAD"]
        ),
        "main"
    );
}

#[test]
fn a_wrong_remote_is_refused_with_its_display_form() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);
    let other = fixture.temp.path().join("other.git");
    checked(
        &fixture.root,
        &fixture.config,
        &[
            "remote",
            "set-url",
            "origin",
            other.to_str().expect("a path"),
        ],
    );

    let reading = git.read_attach(
        &fixture.root,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    let AttachReading::WrongRemote { observed, .. } = reading else {
        panic!("expected a wrong remote, got {reading:?}");
    };
    assert_eq!(observed.as_deref(), other.to_str());
}

#[test]
fn a_folder_that_is_not_a_repository_is_refused_with_its_failure() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);
    let plain = fixture.temp.path().join("plain");
    fs::create_dir(&plain).expect("a plain folder");

    let reading = git.read_attach(
        &plain,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    let AttachReading::NotRepository { error, .. } = reading else {
        panic!("expected a not-a-repository refusal, got {reading:?}");
    };
    assert_eq!(
        error.code(),
        longhorn_git_workspace::GitFailureCode::RepositoryUnavailable
    );
}

#[test]
fn a_clean_detached_checkout_offers_the_same_reattach() {
    let fixture = Fixture::worktree();
    let policy = fixture.policy();
    let git = handle(&policy);
    checked(
        &fixture.root,
        &fixture.config,
        &["checkout", "--detach", "HEAD"],
    );

    let reading = git.read_attach(
        &fixture.root,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    let AttachReading::SwitchOffered { detached, .. } = reading else {
        panic!("expected a reattach offer, got {reading:?}");
    };
    assert!(detached);
}

#[test]
fn remote_aliases_name_the_same_repository() {
    for observed in [
        "git@github.com:example/content.git",
        "git@github.com:example/content",
        "https://github.com/example/content.git",
        "https://github.com/example/content",
        "ssh://git@github.com/example/content.git",
        "HTTPS://GitHub.com/example/content/",
    ] {
        assert!(
            remotes_match(observed, "https://github.com/example/content.git"),
            "{observed}"
        );
    }
    assert!(!remotes_match(
        "git@github.com:example/content-desktop.git",
        "https://github.com/example/content.git"
    ));
    assert_eq!(
        remote_identity("https://user@github.com/example/content.git"),
        "github.com/example/content"
    );
    assert_eq!(
        remote_for_display("https://x-access-token:secret@github.com/example/content.git"),
        "https://github.com/example/content.git"
    );
    assert_eq!(
        remote_for_display("https://host/team/repo@v2.git"),
        "https://host/team/repo@v2.git"
    );
    assert_eq!(
        remote_for_display("ssh://git@github.com/example/content.git"),
        "ssh://github.com/example/content.git"
    );
}

#[test]
fn a_wrong_remote_never_returns_a_caller_seeded_secret() {
    let fixture = Fixture::worktree();
    let other = fixture.temp.path().join("controlled-secret.git");
    support::checked(
        &fixture.root,
        &fixture.config,
        &[
            "remote",
            "set-url",
            "origin",
            other.to_str().expect("a path"),
        ],
    );
    let policy = fixture.policy();
    let git = longhorn_git_workspace::Git::new(
        &policy,
        longhorn_redact::Redactor::new(
            ["controlled-secret".to_owned()],
            longhorn_redact::RedactionRules::common(),
        ),
    );

    let reading = git.read_attach(
        &fixture.root,
        EXPECTED_BRANCH,
        fixture.remote.to_str().expect("a fixture path"),
    );

    let AttachReading::WrongRemote { observed, .. } = reading else {
        panic!("expected a wrong remote, got {reading:?}");
    };
    let observed = observed.expect("the fixture has an origin");
    assert!(!observed.contains("controlled-secret"), "{observed}");
    assert!(observed.contains("[redacted]"), "{observed}");
}

#[test]
fn large_ref_inventory_does_not_block_inspection_or_attach() {
    let fixture = Fixture::worktree();
    let oid = checked(&fixture.root, &fixture.config, &["rev-parse", "HEAD"]);
    checked(&fixture.root, &fixture.config, &["pack-refs", "--all"]);
    let packed = fixture.root.join(".git/packed-refs");
    let existing = fs::read_to_string(&packed).expect("packed refs");
    let mut refs = existing
        .lines()
        .filter(|line| !line.starts_with('#'))
        .map(str::to_owned)
        .collect::<Vec<_>>();
    for index in 0..2500 {
        refs.push(format!(
            "{oid} refs/remotes/origin/large-{index:04}-long-branch-name"
        ));
    }
    refs.push(format!("{oid} refs/remotes/origin/expected-suffix"));
    refs.push(format!("{oid} refs/remotes/origin/target"));
    refs.sort_by(|left, right| {
        left.split_once(' ')
            .map(|(_, name)| name)
            .cmp(&right.split_once(' ').map(|(_, name)| name))
    });
    fs::write(
        packed,
        format!("# pack-refs with: sorted\n{}\n", refs.join("\n")),
    )
    .expect("write packed refs");
    let listing = checked(
        &fixture.root,
        &fixture.config,
        &[
            "for-each-ref",
            "--format=%(refname:short)%09%(symref)",
            "refs/remotes",
        ],
    );
    assert!(listing.len() > 65_536, "fixture exceeds old capture bound");
    let policy = fixture.policy();
    let git = handle(&policy);
    let state = git
        .inspect_worktree(&fixture.root)
        .expect("large catalog does not affect inspection");
    assert_eq!(
        git.list_branches(&state)
            .expect_err("catalog exceeds capture bound")
            .code(),
        longhorn_git_workspace::GitFailureCode::OutputTooLarge
    );
    let remote = checked(
        &fixture.root,
        &fixture.config,
        &["remote", "get-url", "origin"],
    );
    assert!(matches!(
        git.read_attach(&fixture.root, "main", &remote),
        AttachReading::Ready { .. }
    ));
    assert!(matches!(
        git.read_attach(&fixture.root, "target", &remote),
        AttachReading::SwitchOffered {
            create_from_integration_base: false,
            ..
        }
    ));
    assert!(matches!(
        git.read_attach(&fixture.root, "expected", &remote),
        AttachReading::SwitchOffered {
            create_from_integration_base: true,
            ..
        }
    ));
    checked(
        &fixture.root,
        &fixture.config,
        &[
            "symbolic-ref",
            "refs/remotes/origin/alias",
            "refs/remotes/origin/target",
        ],
    );
    assert!(matches!(
        git.read_attach(&fixture.root, "alias", &remote),
        AttachReading::SwitchOffered {
            create_from_integration_base: true,
            ..
        }
    ));
    assert!(matches!(
        git.read_attach(&fixture.root, "HEAD", &remote),
        AttachReading::SwitchOffered {
            create_from_integration_base: true,
            ..
        }
    ));
    checked(
        &fixture.root,
        &fixture.config,
        &["config", "--unset", "remote.origin.url"],
    );
    assert!(matches!(
        git.read_attach(&fixture.root, "target", &remote),
        AttachReading::WrongRemote { observed: None, .. }
    ));
}

#[test]
fn attach_reports_oversized_origin_as_operational_failure() {
    let fixture = Fixture::worktree();
    let huge = format!("https://example.com/{}", "x".repeat(70_000));
    checked(
        &fixture.root,
        &fixture.config,
        &["remote", "set-url", "origin", &huge],
    );
    let policy = fixture.policy();
    let git = handle(&policy);
    let reading = git.read_attach(&fixture.root, "main", "https://example.com/repo");
    assert!(
        matches!(reading, AttachReading::Failed { error } if error.code() == longhorn_git_workspace::GitFailureCode::OutputTooLarge)
    );
}
