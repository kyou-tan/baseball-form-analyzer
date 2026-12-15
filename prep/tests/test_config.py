import config


def test_config_is_dict():
    """pytest の動作確認用。"""
    assert isinstance(config.CONFIG, dict)
